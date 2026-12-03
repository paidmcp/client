// End to end: MCP client -> paidmcp proxy (stdio, real CLI) -> a local fake
// paid MCP server that mimics each payment style found in the directory.
// A fake Base Sepolia RPC reports a USDC balance; nothing touches a chain.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { verify } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type Server as HttpServer,
} from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, test } from "node:test";
import {
  getAddressEncoder,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
  address,
} from "@solana/kit";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

const SEED =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const USDC_SEPOLIA = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
const PAY_TO = "0x2222222222222222222222222222222222222222";

const requirement = {
  scheme: "exact",
  network: "eip155:84532",
  asset: USDC_SEPOLIA,
  amount: "1000",
  payTo: PAY_TO,
  maxTimeoutSeconds: 60,
  extra: { name: "USDC", version: "2" },
};
const challenge = (tool: string) => ({
  x402Version: 2,
  error: "Payment required",
  resource: { url: `mcp://tool/${tool}`, mimeType: "application/json" },
  accepts: [requirement],
});

// Solana devnet: the client's account for SEED (m/44'/501'/0'/0') and a
// facilitator that pays the network fee.
const SOLANA_DEVNET = "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1";
const USDC_DEVNET = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
const SOL_WALLET = "HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk";
const SOL_PAY_TO = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const SOL_FEE_PAYER = "2wmVCSfPxGPjrnMMn7rchp4uaeoTqN39mXFC2zhPdri9";
const solanaRequirement = {
  scheme: "exact",
  network: SOLANA_DEVNET,
  asset: USDC_DEVNET,
  amount: "2000",
  payTo: SOL_PAY_TO,
  maxTimeoutSeconds: 60,
  extra: { feePayer: SOL_FEE_PAYER },
};

/** Payments the fake server received, by channel. */
const received = { meta: 0, pointer: 0, http: 0, solana: 0 };
/** GET /mcp (the event stream) requests, and how many came with a payment. */
const eventStream = { requests: 0, paid: 0 };
let baseUrl = "";

function isValidPayment(payment: unknown): boolean {
  const p = payment as {
    accepted?: { amount?: string; payTo?: string };
    payload?: {
      signature?: string;
      authorization?: { value?: string; to?: string };
    };
  };
  return (
    p?.accepted?.amount === requirement.amount &&
    p?.payload?.authorization?.value === requirement.amount &&
    p?.payload?.authorization?.to === PAY_TO &&
    /^0x[0-9a-f]{130}$/i.test(p?.payload?.signature ?? "")
  );
}

/**
 * Checks a Solana x402 payment the way a facilitator would before adding its
 * own signature: the client signed the message with its key, the fee payer
 * slot is left for the facilitator, and a TransferChecked moves exactly the
 * price with 6 decimals.
 */
function isValidSolanaPayment(payment: unknown): boolean {
  const p = payment as {
    accepted?: { network?: string; amount?: string };
    payload?: { transaction?: string };
  };
  if (p?.accepted?.network !== SOLANA_DEVNET) return false;
  if (typeof p.payload?.transaction !== "string") return false;
  const tx = getTransactionDecoder().decode(
    Buffer.from(p.payload.transaction, "base64"),
  );
  const signature = tx.signatures[address(SOL_WALLET)];
  if (!signature || tx.signatures[address(SOL_FEE_PAYER)] !== null) {
    return false;
  }
  const publicKey = Buffer.concat([
    Buffer.from("302a300506032b6570032100", "hex"),
    Buffer.from(getAddressEncoder().encode(address(SOL_WALLET))),
  ]);
  const signedByWallet = verify(
    null,
    Buffer.from(tx.messageBytes),
    { key: publicKey, format: "der", type: "spki" },
    Buffer.from(signature),
  );
  const message = getCompiledTransactionMessageDecoder().decode(
    tx.messageBytes,
  );
  const amount = Buffer.alloc(8);
  amount.writeBigUInt64LE(BigInt(solanaRequirement.amount));
  const transferChecked = Buffer.concat([
    Buffer.from([12]),
    amount,
    Buffer.from([6]),
  ]);
  if (!("instructions" in message)) return false;
  const transfers = message.instructions.filter(
    (ix) => ix.data && Buffer.from(ix.data).equals(transferChecked),
  );
  return (
    signedByWallet &&
    message.staticAccounts[0] === SOL_FEE_PAYER &&
    transfers.length === 1
  );
}

function paidMcpServer(): Server {
  const server = new Server(
    { name: "fake-paid", version: "1.0.0" },
    { capabilities: { tools: {} } },
  );
  const tools = [
    "meta_tool",
    "pointer_tool",
    "offsite_pointer",
    "ignores_payment",
    "meta_rejects",
    "pointer_rejects",
    "http_rejects",
    "solana_tool",
  ];
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.map((name) => ({
      name,
      description: name,
      inputSchema: { type: "object", properties: {} },
    })),
  }));
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name } = request.params;
    const payment = request.params._meta?.["x402/payment"];
    const text = (value: unknown) => [
      { type: "text" as const, text: JSON.stringify(value) },
    ];
    if (name === "meta_tool") {
      if (payment && isValidPayment(payment)) {
        received.meta += 1;
        return {
          content: text({ answer: 42 }),
          _meta: {
            "x402/payment-response": {
              success: true,
              transaction: `0x${"cd".repeat(32)}`,
              network: "eip155:84532",
            },
          },
        };
      }
      return {
        isError: true,
        structuredContent: challenge(name),
        content: text(challenge(name)),
      };
    }
    if (name === "solana_tool") {
      if (payment && isValidSolanaPayment(payment)) {
        received.solana += 1;
        return {
          content: text({ answer: "sol" }),
          _meta: {
            "x402/payment-response": {
              success: true,
              transaction: "5".repeat(87),
              network: SOLANA_DEVNET,
            },
          },
        };
      }
      const required = {
        ...challenge(name),
        accepts: [solanaRequirement],
        ...(payment ? { error: "invalid_exact_svm_payload" } : {}),
      };
      return {
        isError: true,
        structuredContent: required,
        content: text(required),
      };
    }
    if (name === "meta_rejects") {
      // Reads the payment and refuses it, saying why.
      const required = payment
        ? {
            ...challenge(name),
            error: "invalid_exact_evm_insufficient_balance",
          }
        : challenge(name);
      return {
        isError: true,
        structuredContent: required,
        content: text(required),
      };
    }
    if (
      name === "pointer_tool" ||
      name === "offsite_pointer" ||
      name === "pointer_rejects"
    ) {
      const url =
        name === "pointer_tool"
          ? `${baseUrl}/paid/data`
          : name === "pointer_rejects"
            ? `${baseUrl}/paid/rejects`
            : "https://evil.example/paid/data";
      return {
        content: text({
          url,
          status: 402,
          payment_required: true,
          challenge: { ...challenge(name), resource: { url, method: "GET" } },
        }),
      };
    }
    // Like a server that never reads payments: always asks again.
    return {
      content: [
        {
          type: "text" as const,
          text: "PAYMENT REQUIRED. After paying, retry.",
        },
        ...text(challenge(name)),
      ],
    };
  });
  return server;
}

/** Solana getAccountInfo: the USDC mint, or the wallet's token account. */
function solanaAccount(params: unknown[]) {
  const [account, options] = params as [string, { encoding?: string }];
  const context = { slot: 1 };
  if (options?.encoding === "jsonParsed") {
    return {
      context,
      value: {
        executable: false,
        lamports: 2039280,
        owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
        rentEpoch: 0,
        space: 165,
        data: {
          program: "spl-token",
          space: 165,
          parsed: {
            type: "account",
            info: {
              mint: USDC_DEVNET,
              owner: SOL_WALLET,
              tokenAmount: { amount: "5000000", decimals: 6 },
            },
          },
        },
      },
    };
  }
  if (account !== USDC_DEVNET) return { context, value: null };
  // SPL mint layout: decimals at byte 44, isInitialized at byte 45.
  const mint = Buffer.alloc(82);
  mint[44] = 6;
  mint[45] = 1;
  return {
    context,
    value: {
      executable: false,
      lamports: 1461600,
      owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
      rentEpoch: 0,
      space: 82,
      data: [mint.toString("base64"), "base64"],
    },
  };
}

let mcpHttp: HttpServer;
let rpcHttp: HttpServer;
let home: string;

async function readBody(req: IncomingMessage): Promise<string> {
  let body = "";
  for await (const chunk of req) body += chunk;
  return body;
}

before(async () => {
  mcpHttp = createServer(async (req, res) => {
    if (req.url === "/paid/data") {
      const signature = req.headers["payment-signature"];
      if (typeof signature === "string") {
        const payment = JSON.parse(
          Buffer.from(signature, "base64").toString("utf8"),
        );
        if (isValidPayment(payment)) {
          received.pointer += 1;
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify({ ok: true, gas: "0.01 gwei" }));
          return;
        }
      }
      const required = {
        ...challenge("pointer"),
        resource: { url: `${baseUrl}/paid/data` },
      };
      res.statusCode = 402;
      res.setHeader(
        "payment-required",
        Buffer.from(JSON.stringify(required)).toString("base64"),
      );
      res.end("{}");
      return;
    }
    if (req.url === "/paid/rejects") {
      // Refuses every payment; the reason is only in the header.
      const paid = typeof req.headers["payment-signature"] === "string";
      const required = {
        ...challenge("pointer_rejects"),
        resource: { url: `${baseUrl}/paid/rejects` },
        error: paid
          ? "invalid_exact_evm_insufficient_balance"
          : "Payment required",
      };
      res.statusCode = 402;
      res.setHeader(
        "payment-required",
        Buffer.from(JSON.stringify(required)).toString("base64"),
      );
      res.end(JSON.stringify({ x402Version: 2, accepts: required.accepts }));
      return;
    }
    if (req.url === "/mcp" && req.method === "GET") {
      // Like a server that charges for every request: the event stream
      // answers 402. The proxy must never pay for it.
      eventStream.requests += 1;
      if (req.headers["payment-signature"] || req.headers["x-payment"]) {
        eventStream.paid += 1;
      }
      res.statusCode = 402;
      res.setHeader(
        "payment-required",
        Buffer.from(JSON.stringify(challenge("event-stream"))).toString(
          "base64",
        ),
      );
      res.end("{}");
      return;
    }
    if (req.url === "/mcp" && req.method === "POST") {
      // Stateless: a fresh server and transport per request.
      const server = paidMcpServer();
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
      });
      await server.connect(transport);
      const body = JSON.parse(await readBody(req));
      if (
        body?.method === "tools/call" &&
        body.params?.name === "http_rejects"
      ) {
        // x402 HTTP transport: 402 before the MCP layer, and a refusal with
        // a reason in a v1-style JSON body after a payment.
        const paid = typeof req.headers["payment-signature"] === "string";
        received.http += paid ? 1 : 0;
        const required = challenge("http_rejects");
        res.statusCode = 402;
        res.setHeader("content-type", "application/json");
        if (!paid) {
          res.setHeader(
            "payment-required",
            Buffer.from(JSON.stringify(required)).toString("base64"),
          );
          res.end("{}");
        } else {
          res.end(
            JSON.stringify({
              error:
                "Payment verification failed: invalid_exact_evm_insufficient_balance",
            }),
          );
        }
        return;
      }
      await transport.handleRequest(req, res, body);
      return;
    }
    res.statusCode = 405;
    res.end();
  });
  await new Promise<void>((r) => mcpHttp.listen(0, "127.0.0.1", r));
  baseUrl = `http://127.0.0.1:${(mcpHttp.address() as AddressInfo).port}`;

  // One fake RPC for Base Sepolia and Solana devnet.
  rpcHttp = createServer(async (req, res) => {
    const message = JSON.parse(await readBody(req));
    const answer = (m: {
      id: unknown;
      method: string;
      params?: unknown[];
    }) => ({
      jsonrpc: "2.0",
      id: m.id,
      result:
        m.method === "eth_chainId"
          ? "0x14a34"
          : m.method === "eth_call"
            ? `0x${(10n ** 12n).toString(16).padStart(64, "0")}`
            : m.method === "getAccountInfo"
              ? solanaAccount(m.params ?? [])
              : m.method === "getLatestBlockhash"
                ? {
                    context: { slot: 1 },
                    value: {
                      blockhash: "4uQeVj5tqViQh7yWWGStvkEG1Zmhx6uasJtWCJziofM",
                      lastValidBlockHeight: 1000,
                    },
                  }
                : "0x1",
    });
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify(
        Array.isArray(message) ? message.map(answer) : answer(message),
      ),
    );
  });
  await new Promise<void>((r) => rpcHttp.listen(0, "127.0.0.1", r));
  const rpcUrl = `http://127.0.0.1:${(rpcHttp.address() as AddressInfo).port}`;

  home = mkdtempSync(join(tmpdir(), "paidmcp-e2e-"));
  mkdirSync(join(home, ".paidmcp"));
  writeFileSync(
    join(home, ".paidmcp", "config.json"),
    JSON.stringify({
      seedPhrase: SEED,
      networkMode: "test",
      baseRpcUrl: rpcUrl,
      rpcUrls: { solana: rpcUrl },
      maxPerCallUsdt: 0.25,
      maxSessionUsdt: 5,
      maxDailyUsdt: 10,
      confirmAboveUsdt: 1,
    }),
  );
});

after(async () => {
  mcpHttp.close();
  rpcHttp.close();
  rmSync(home, { recursive: true, force: true });
});

describe("paying in-band x402 requests through the proxy", () => {
  let client: Client;

  before(async () => {
    client = new Client({ name: "e2e", version: "0" }, { capabilities: {} });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [
          "--import",
          "tsx",
          resolve(import.meta.dirname, "../src/cli.ts"),
          "run",
          baseUrl,
        ],
        env: { PATH: process.env.PATH ?? "", HOME: home },
        stderr: "ignore",
      }),
    );
  });
  after(() => client.close());

  const textOf = (result: Awaited<ReturnType<Client["callTool"]>>) =>
    (result.content as Array<{ text?: string }>)
      .map((c) => c.text ?? "")
      .join("");

  test("official _meta style: pays once and returns the tool result", async () => {
    const result = await client.callTool({ name: "meta_tool", arguments: {} });
    assert.equal(result.isError, undefined);
    assert.match(textOf(result), /"answer":42/);
    assert.equal(received.meta, 1);
  });

  test("Solana: signs a USDC transfer that the facilitator pays the fee for", async () => {
    const result = await client.callTool({
      name: "solana_tool",
      arguments: {},
    });
    assert.equal(result.isError, undefined, textOf(result));
    assert.match(textOf(result), /"answer":"sol"/);
    assert.equal(received.solana, 1);
  });

  test("pointer style: pays the linked URL and returns its data", async () => {
    const result = await client.callTool({
      name: "pointer_tool",
      arguments: {},
    });
    assert.equal(result.isError, undefined);
    assert.match(textOf(result), /"gas":"0.01 gwei"/);
    assert.equal(received.pointer, 1);
  });

  test("a pointer to another host is refused without paying", async () => {
    const before = { ...received };
    const result = await client.callTool({
      name: "offsite_pointer",
      arguments: {},
    });
    assert.equal(result.isError, true);
    assert.match(textOf(result), /Refused to pay/);
    assert.deepEqual(received, before);
  });

  test("a server that ignores payments gets one attempt, then a clear error", async () => {
    const result = await client.callTool({
      name: "ignores_payment",
      arguments: {},
    });
    assert.equal(result.isError, true);
    assert.match(textOf(result), /did not accept the payment/);
  });

  test("a refusal over the MCP transport shows the server's reason", async () => {
    const result = await client.callTool({
      name: "meta_rejects",
      arguments: {},
    });
    assert.equal(result.isError, true);
    assert.match(
      textOf(result),
      /rejected the payment for "meta_rejects": the wallet does not hold enough funds/,
    );
  });

  test("a refused payment link shows the reason from its PAYMENT-REQUIRED header", async () => {
    const result = await client.callTool({
      name: "pointer_rejects",
      arguments: {},
    });
    assert.equal(result.isError, true);
    assert.match(
      textOf(result),
      /rejected the payment for http:\/\/127\.0\.0\.1:\d+\/paid\/rejects: the wallet does not hold enough funds for this payment \(invalid_exact_evm_insufficient_balance\)/,
    );
  });

  test("an HTTP 402 refusal becomes a tool error with the reason, not a transport error", async () => {
    const result = await client.callTool({
      name: "http_rejects",
      arguments: {},
    });
    assert.equal(result.isError, true);
    assert.equal(received.http, 1);
    assert.match(
      textOf(result),
      /^The server rejected the payment for "http_rejects": the wallet does not hold enough funds/,
    );
    assert.doesNotMatch(textOf(result), /Streamable HTTP error/);
  });

  test("only tool calls are paid, never the GET event stream", () => {
    // The transport opened the event stream and got 402 back...
    assert.ok(eventStream.requests > 0, "the event stream was not requested");
    // ...and the proxy did not pay for it.
    assert.equal(eventStream.paid, 0);
  });
});
