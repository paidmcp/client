import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  GetPromptRequestSchema,
  ListPromptsRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { wrapFetchWithPayment } from "@x402/fetch";
import type { PaymentRequired } from "@x402/fetch";
import { BalanceCache } from "../chains/balances.js";
import { createSigners } from "../chains/keys.js";
import { getLedgerPath, loadConfig } from "../config.js";
import { normalizeEndpoint } from "../endpoint.js";
import { createPaymentClient } from "../payments/client.js";
import { confirmPayment } from "../payments/confirm.js";
import {
  type PaymentRequiredLike,
  detectPaymentRequest,
  isSameSitePointer,
  payOnlyForToolCalls,
} from "../payments/inband.js";
import { SpendLedger } from "../payments/ledger.js";
import {
  describeReason,
  reasonFromHttp,
  reasonFromObject,
  rejectionMessage,
} from "../payments/rejection.js";
import { version } from "../version.js";

// stdout carries the MCP protocol: every log line must go to stderr.
const log = (message: string) => console.error(`[paidmcp] ${message}`);

type CallToolParams = Parameters<Client["callTool"]>[0];

export async function runProxy(endpoint: string): Promise<void> {
  const cfg = loadConfig();
  cfg.warnings.forEach((w) => log(`warning: ${w}`));
  const baseUrl = normalizeEndpoint(endpoint);
  const host = new URL(baseUrl).host;

  const signers = await createSigners(cfg.seedPhrase, {
    solana: cfg.accepted.some((a) => a.kind === "svm"),
  });
  const balances = new BalanceCache(cfg.accepted, {
    evm: signers.evm.address,
    svm: signers.svm?.address,
  });
  await balances.refresh();
  log(
    `paying from ${signers.evm.address}${signers.svm ? ` (EVM) and ${signers.svm.address} (Solana)` : ""} on ${cfg.accepted.map((a) => a.label).join(", ")}`,
  );

  const mcp = new Server(
    { name: `paidmcp-proxy:${host}`, version },
    { capabilities: { tools: {}, resources: {}, prompts: {} } },
  );

  const paymentClient = createPaymentClient({
    accepted: cfg.accepted,
    limits: cfg,
    signers,
    balances,
    ledger: new SpendLedger(getLedgerPath()),
    confirm: (message) => confirmPayment(mcp, message, cfg.confirmAboveUsdt),
    payee: host,
    log,
  });

  const paidFetch = wrapFetchWithPayment(fetch, paymentClient);

  const upstream = new Client(
    { name: `paidmcp-upstream:${host}`, version },
    { capabilities: {} },
  );
  await upstream.connect(
    new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      fetch: payOnlyForToolCalls(paidFetch, fetch, (tool, reason) =>
        log(
          `server rejected the payment for ${tool}: ${reason ? describeReason(reason) : "no reason given"}`,
        ),
      ),
    }),
  );

  mcp.setRequestHandler(ListToolsRequestSchema, async (request) => {
    return upstream.listTools(request.params);
  });

  mcp.setRequestHandler(CallToolRequestSchema, async (request) => {
    await balances.refresh();
    try {
      const result = await upstream.callTool(request.params);
      // Payment requests can also arrive inside the tool result (official
      // x402 MCP transport, or a pointer to a paid HTTP URL). At most one
      // paid retry is made per call.
      const paymentRequest = detectPaymentRequest(result);
      if (!paymentRequest) return result;
      if (paymentRequest.kind === "pointer") {
        return await payPointer(paymentRequest);
      }
      return await payInBand(request.params, paymentRequest.paymentRequired);
    } catch (error) {
      const raw = error instanceof Error ? error.message : String(error);
      // x402's own spend-control errors name its internal option; point the
      // user at the setting they actually control.
      const message = raw.includes("spendControls.maxAmountPerPayment")
        ? `The price is above your per-call cap (maxPerCallUsdt=${cfg.maxPerCallUsdt}). Raise "maxPerCallUsdt" in ~/.paidmcp/config.json to allow it.`
        : raw;
      log(`tool call failed: ${raw}`);
      return { isError: true, content: [{ type: "text", text: message }] };
    }
  });

  /** Official x402 MCP transport: retry with params._meta["x402/payment"]. */
  async function payInBand(
    params: CallToolParams,
    paymentRequired: PaymentRequiredLike,
  ) {
    const payload = await paymentClient.createPaymentPayload(
      paymentRequired as unknown as PaymentRequired,
    );
    const retry = await upstream.callTool({
      ...params,
      _meta: { ...(params._meta ?? {}), "x402/payment": payload },
    });
    const again = detectPaymentRequest(retry);
    if (again) {
      // Same request as before: the server most likely never read the
      // payment. A different error is the server's verdict on it.
      const unchanged =
        JSON.stringify(again.paymentRequired) ===
        JSON.stringify(paymentRequired);
      const reason = reasonFromObject(again.paymentRequired);
      log(
        `server did not accept the payment for ${params.name}: ${unchanged ? "it ignored the payment" : reason ? describeReason(reason) : "no reason given"}`,
      );
      const text = unchanged
        ? `The server did not accept the payment for "${params.name}": it asked for payment again without reading it, so it probably does not support paying inside MCP tool calls (x402 "_meta" payments). The server confirmed no payment; no further payment was attempted. The signed authorization expires on its own and counts toward your spend caps.`
        : rejectionMessage(`"${params.name}"`, reason);
      return { isError: true, content: [{ type: "text", text }] };
    }
    const receipt = (
      retry._meta as
        { "x402/payment-response"?: { transaction?: string } } | undefined
    )?.["x402/payment-response"];
    if (receipt?.transaction) {
      log(`payment settled for ${params.name}: ${receipt.transaction}`);
    }
    return retry;
  }

  /** The result points at a paid HTTP URL: pay it and return its data. */
  async function payPointer(request: { url: string; method: string }) {
    if (!isSameSitePointer(request.url, baseUrl)) {
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: `Refused to pay ${request.url}: payment links must stay on ${host} and use https.`,
          },
        ],
      };
    }
    if (request.method !== "GET") {
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: `The server asks for payment at ${request.url} with ${request.method}, which this client does not support.`,
          },
        ],
      };
    }
    const response = await paidFetch(request.url, {
      headers: { accept: "application/json" },
    });
    const text = await response.text();
    if (response.status === 402) {
      // paidFetch sent a payment and the server refused it.
      const reason = reasonFromHttp(response.headers, text);
      log(
        `server rejected the payment for ${request.url}: ${reason ? describeReason(reason) : "no reason given"}`,
      );
      return {
        isError: true,
        content: [
          { type: "text", text: rejectionMessage(request.url, reason) },
        ],
      };
    }
    if (!response.ok) {
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: `Paid request to ${request.url} failed with HTTP ${response.status}: ${text.slice(0, 500)}`,
          },
        ],
      };
    }
    let structuredContent: Record<string, unknown> | undefined;
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        structuredContent = parsed;
      }
    } catch {
      // not JSON; return the text as is
    }
    return {
      content: [{ type: "text" as const, text }],
      ...(structuredContent ? { structuredContent } : {}),
    };
  }

  mcp.setRequestHandler(ListResourcesRequestSchema, async (request) => {
    return upstream.listResources(request.params);
  });

  mcp.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    return upstream.readResource(request.params);
  });

  mcp.setRequestHandler(ListPromptsRequestSchema, async (request) => {
    return upstream.listPrompts(request.params);
  });

  mcp.setRequestHandler(GetPromptRequestSchema, async (request) => {
    return upstream.getPrompt(request.params);
  });

  const transport = new StdioServerTransport();
  // Exit with the MCP client instead of lingering on the upstream stream.
  process.stdin.on("end", () => process.exit(0));
  await mcp.connect(transport);
}
