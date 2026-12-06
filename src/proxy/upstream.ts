import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { wrapFetchWithPayment } from "@x402/fetch";
import type { PaymentRequired, x402Client } from "@x402/fetch";
import { explainPaymentError } from "../payments/client.js";
import {
  type PaymentRequiredLike,
  detectPaymentRequest,
  isSameSitePointer,
  payOnlyForToolCalls,
} from "../payments/inband.js";
import {
  describeReason,
  reasonFromHttp,
  reasonFromObject,
  rejectionMessage,
} from "../payments/rejection.js";
import { version } from "../version.js";
import { connectReason } from "./revision.js";

export type CallToolParams = Parameters<Client["callTool"]>[0];
export type CallToolResult = Awaited<ReturnType<Client["callTool"]>>;

export type PaidUpstream = {
  /** The MCP connection to the paid server, for everything but tool calls. */
  client: Client;
  /**
   * Calls a tool and pays when the server asks, at most once per call. A
   * refused or failed payment comes back as a tool error, never as a throw.
   */
  callTool(params: CallToolParams): Promise<CallToolResult>;
};

/**
 * Connects to a paid MCP server at `<baseUrl>/mcp`. Every payment goes
 * through `paymentClient`, so its caps and approvals apply whichever way the
 * server asks: an HTTP 402, a payment request inside the tool result, or a
 * pointer to a paid URL on the same host.
 */
export async function connectUpstream(
  baseUrl: string,
  deps: {
    paymentClient: x402Client;
    maxPerCallUsdt: number;
    log: (message: string) => void;
    /** Told when a call fails outright, so a caller can reconnect. */
    onFailure?: () => void;
  },
): Promise<PaidUpstream> {
  const { paymentClient, log } = deps;
  const host = new URL(baseUrl).host;
  const paidFetch = wrapFetchWithPayment(fetch, paymentClient);

  const client = new Client(
    { name: `paidmcp-upstream:${host}`, version },
    { capabilities: {} },
  );
  await client
    .connect(
      new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
        fetch: payOnlyForToolCalls(paidFetch, fetch, (tool, reason) =>
          log(
            `server rejected the payment for ${tool}: ${reason ? describeReason(reason) : "no reason given"}`,
          ),
        ),
      }),
    )
    .catch((error: unknown) => {
      throw new Error(connectReason(error));
    });

  async function callTool(params: CallToolParams): Promise<CallToolResult> {
    try {
      const result = await client.callTool(params);
      // Payment requests can also arrive inside the tool result (official
      // x402 MCP transport, or a pointer to a paid HTTP URL). At most one
      // paid retry is made per call.
      const paymentRequest = detectPaymentRequest(result);
      if (!paymentRequest) return result;
      if (paymentRequest.kind === "pointer") {
        return await payPointer(paymentRequest);
      }
      return await payInBand(params, paymentRequest.paymentRequired);
    } catch (error) {
      const raw = error instanceof Error ? error.message : String(error);
      const message = explainPaymentError(raw, deps.maxPerCallUsdt);
      log(`tool call failed: ${raw}`);
      deps.onFailure?.();
      return { isError: true, content: [{ type: "text", text: message }] };
    }
  }

  /** Official x402 MCP transport: retry with params._meta["x402/payment"]. */
  async function payInBand(
    params: CallToolParams,
    paymentRequired: PaymentRequiredLike,
  ): Promise<CallToolResult> {
    const payload = await paymentClient.createPaymentPayload(
      paymentRequired as unknown as PaymentRequired,
    );
    const retry = await client.callTool({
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
  async function payPointer(request: {
    url: string;
    method: string;
  }): Promise<CallToolResult> {
    const refuse = (text: string): CallToolResult => ({
      isError: true,
      content: [{ type: "text", text }],
    });
    if (!isSameSitePointer(request.url, baseUrl)) {
      return refuse(
        `Refused to pay ${request.url}: payment links must stay on ${host} and use https.`,
      );
    }
    if (request.method !== "GET") {
      return refuse(
        `The server asks for payment at ${request.url} with ${request.method}, which this client does not support.`,
      );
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
      return refuse(rejectionMessage(request.url, reason));
    }
    if (!response.ok) {
      return refuse(
        `Paid request to ${request.url} failed with HTTP ${response.status}: ${text.slice(0, 500)}`,
      );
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

  return { client, callTool };
}
