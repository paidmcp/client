// End to end: MCP client -> paidmcp proxy (stdio, real CLI) -> a local fake
// paid MCP server that mimics each payment style found in the directory.
// A fake RPC (helpers/fake-chain.ts) reports balances on Base Sepolia and
// Solana devnet; nothing touches a chain.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type Server as HttpServer,
} from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import {
  FROZEN_EVM_PAYEE,
  SOLANA_DEVNET,
  isValidSolanaPayment,
  solanaRequirement,
  startFakeRpc,
} from "./helpers/fake-chain.js";
import { SEED } from "./helpers/fixtures.js";

const USDC_SEPOLIA = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
const PAY_TO = "0x2f0e3a6b1c9d4e5f7a8b9c0d1e2f3a4b5c6d7e8f";
/** On the bundled OFAC SDN list. */
const SANCTIONED_PAY_TO = "0x098B716B8Aaf21512996dC57EB0615e2383E2f96";
/** Not in the server's own wallet file. */
const ROTATED_PAY_TO = "0x5c4D3e2F1a0B9c8D7e6F5a4B3c2D1e0F9a8B7c6D";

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

/** Payments the fake server received, by channel. */
const received = { meta: 0, pointer: 0, http: 0, solana: 0, payee: 0 };
/** Tools that ask to be paid at an address the client must refuse. */
const PAYEE_TOOLS: Record<string, string> = {
  sanctioned_tool: SANCTIONED_PAY_TO,
  frozen_tool: FROZEN_EVM_PAYEE,
  rotated_tool: ROTATED_PAY_TO,
};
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
    p?.payload?.authorization?.to?.toLowerCase() === PAY_TO &&
    /^0x[0-9a-f]{130}$/i.test(p?.payload?.signature ?? "")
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
    ...Object.keys(PAYEE_TOOLS),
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
    if (Object.hasOwn(PAYEE_TOOLS, name)) {
      if (payment) received.payee += 1;
      const required = {
        ...challenge(name),
        accepts: [{ ...requirement, payTo: PAYEE_TOOLS[name] }],
      };
      return {
        isError: true,
        structuredContent: required,
        content: text(required),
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

/**
 * A directory that lists the fake server. Every paid tool asks for $0.001;
 * two are listed below that, and solana_tool is not listed at all.
 */
function directory() {
  const tool = (name: string, priceUsdt: number) => ({
    name,
    description: `${name} returns the answer`,
    priceUsdt,
  });
  const listing = {
    name: "Fake Paid",
    tagline: "A fake paid server",
    description: "Mimics each payment style.",
    author: "tests",
    listingType: "live",
    chains: ["base"],
    tags: ["testing"],
    addedAt: "2026-12-01",
  };
  return {
    mcps: [
      {
        ...listing,
        id: "fake-paid",
        endpoint: baseUrl,
        tools: [
          tool("meta_tool", 0.001),
          tool("pointer_tool", 0.0005),
          tool("http_rejects", 0.0005),
        ],
      },
      // Plain http on a public host: never connected to, so never listed.
      {
        ...listing,
        id: "insecure",
        endpoint: "http://insecure.example",
        tools: [tool("meta_tool", 0.001)],
      },
    ],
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
    if (req.url === "/.well-known/x402") {
      // The seller's own wallet file: names PAY_TO (and an example
      // placeholder, which never counts) for Base Sepolia.
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          x402Version: 2,
          resources: [
            {
              resource: `${baseUrl}/paid/data`,
              accepts: [{ ...requirement, network: "base-sepolia" }],
            },
          ],
          docs: {
            example: {
              accepts: [
                {
                  ...requirement,
                  payTo: "0x1111111111111111111111111111111111111111",
                },
              ],
            },
          },
        }),
      );
      return;
    }
    if (req.url === "/directory.json") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(directory()));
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

  const rpc = await startFakeRpc();
  rpcHttp = rpc.server;
  const rpcUrl = rpc.url;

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

describe("run: a listed server gets the directory's limits", () => {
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
          "--directory-url",
          `${baseUrl}/directory.json`,
        ],
        env: { PATH: process.env.PATH ?? "", HOME: home },
        stderr: "ignore",
      }),
    );
  });
  after(() => client.close());

  const call = async (name: string) => {
    const result = await client.callTool({ name, arguments: {} });
    return {
      isError: result.isError,
      text: (result.content as Array<{ text?: string }>)
        .map((c) => c.text ?? "")
        .join(""),
    };
  };

  test("a call at the listed price is paid", async () => {
    const before = received.meta;
    const result = await call("meta_tool");
    assert.equal(result.isError, undefined, result.text);
    assert.equal(received.meta, before + 1);
  });

  test("a quote above the listed price is refused, nothing paid", async () => {
    const before = { ...received };
    const result = await call("pointer_tool");
    assert.equal(result.isError, true);
    assert.match(
      result.text,
      /127\.0\.0\.1:\d+ is listed in the directory, and the server asks \$0\.001 for "pointer_tool", more than its listed price of \$0\.0005/,
    );
    assert.deepEqual(received, before);
  });

  test("a tool the listing does not price is not paid for", async () => {
    const before = { ...received };
    const result = await call("solana_tool");
    assert.equal(result.isError, true);
    assert.match(result.text, /has no listed price in the directory/);
    assert.deepEqual(received, before);
  });
});

describe("directory mode: one proxy for every listed server", () => {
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
          "directory",
          "--url",
          `${baseUrl}/directory.json`,
        ],
        env: { PATH: process.env.PATH ?? "", HOME: home },
        stderr: "ignore",
      }),
    );
  });
  after(() => client.close());

  type Result = Awaited<ReturnType<Client["callTool"]>>;
  const textOf = (result: Result) =>
    (result.content as Array<{ text?: string }>)
      .map((c) => c.text ?? "")
      .join("");
  const callListed = (tool: string, server = "fake-paid") =>
    client.callTool({
      name: "call_paid_tool",
      arguments: { server, tool, arguments: {} },
    });

  test("offers search, describe and call", async () => {
    const { tools } = await client.listTools();
    assert.deepEqual(
      tools.map((tool) => tool.name),
      ["search_paid_tools", "describe_paid_tool", "call_paid_tool"],
    );
  });

  test("search finds a listed tool with its price and what the caps do", async () => {
    const result = await client.callTool({
      name: "search_paid_tools",
      arguments: { query: "meta" },
    });
    assert.equal(result.isError, undefined, textOf(result));
    const data = result.structuredContent as {
      results: Array<Record<string, unknown>>;
      servers: number;
      note?: string;
    };
    // The plain-http listing was dropped.
    assert.equal(data.servers, 1);
    assert.deepEqual(data.results[0], {
      server: "fake-paid",
      serverName: "Fake Paid",
      tool: "meta_tool",
      description: "meta_tool returns the answer",
      priceUsd: 0.001,
      payWith: ["base"],
      freeTrial: false,
      withYourCaps: "paid without a prompt",
    });
    assert.match(data.note ?? "", /test mode/);
  });

  test("describe returns the live input schema and the listed price", async () => {
    const result = await client.callTool({
      name: "describe_paid_tool",
      arguments: { server: "fake-paid", tool: "meta_tool" },
    });
    assert.equal(result.isError, undefined, textOf(result));
    const data = result.structuredContent as Record<string, unknown>;
    assert.deepEqual(data.inputSchema, { type: "object", properties: {} });
    assert.equal(data.priceUsd, 0.001);
  });

  test("a call at the listed price is paid and returns the result", async () => {
    const before = received.meta;
    const result = await callListed("meta_tool");
    assert.equal(result.isError, undefined, textOf(result));
    assert.match(textOf(result), /"answer":42/);
    assert.equal(received.meta, before + 1);
  });

  test("a quote above the listed price is refused, nothing paid", async () => {
    const before = { ...received };
    const result = await callListed("pointer_tool");
    assert.equal(result.isError, true);
    assert.match(
      textOf(result),
      /the server asks \$0\.001 for "pointer_tool", more than its listed price of \$0\.0005/,
    );
    assert.deepEqual(received, before);
  });

  test("the listed price also binds an HTTP 402 quote", async () => {
    const before = { ...received };
    const result = await callListed("http_rejects");
    assert.equal(result.isError, true);
    assert.match(textOf(result), /more than its listed price of \$0\.0005/);
    assert.deepEqual(received, before);
  });

  test("a tool with no listed price is never paid for", async () => {
    const before = { ...received };
    const result = await callListed("solana_tool");
    assert.equal(result.isError, true);
    assert.match(textOf(result), /has no listed price in the directory/);
    assert.deepEqual(received, before);
  });

  test("a server that is not listed cannot be called", async () => {
    const result = await callListed("meta_tool", "insecure");
    assert.equal(result.isError, true);
    assert.match(textOf(result), /No server with the id "insecure" is listed/);
  });

  test("bad arguments are explained, not thrown", async () => {
    const result = await client.callTool({
      name: "call_paid_tool",
      arguments: { server: "fake-paid" },
    });
    assert.equal(result.isError, true);
    assert.match(textOf(result), /Invalid arguments: tool/);
  });
});

describe("call: one paid tool call from the terminal", () => {
  /** Runs the real CLI with no terminal attached, as a script would. */
  const cli = (args: string[], homeDir = home) =>
    new Promise<{ code: number; stdout: string; stderr: string }>((done) => {
      const child = execFile(
        process.execPath,
        [
          "--import",
          "tsx",
          resolve(import.meta.dirname, "../src/cli.ts"),
          "call",
          ...args,
        ],
        { env: { PATH: process.env.PATH ?? "", HOME: homeDir } },
        (error, stdout, stderr) =>
          done({
            code: typeof error?.code === "number" ? error.code : 0,
            stdout,
            stderr,
          }),
      );
      child.stdin?.end();
    });

  test("with no tool, lists the server's tools and pays nothing", async () => {
    const before = { ...received };
    const result = await cli([baseUrl]);
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /^meta_tool\n {2}arguments: no arguments/);
    assert.match(result.stdout, /\nsolana_tool\n/);
    assert.match(result.stderr, /Call one with: npx paidmcp-client call/);
    assert.deepEqual(received, before);
  });

  test("pays once and prints only the result on stdout", async () => {
    const before = received.meta;
    const result = await cli([baseUrl, "meta_tool", "{}"]);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout, '{"answer":42}\n');
    assert.match(result.stderr, /signed payment of \$0\.001/);
    assert.equal(received.meta, before + 1);
  });

  test("a refused payment exits 1 with the reason and no result", async () => {
    const before = { ...received };
    const result = await cli([baseUrl, "offsite_pointer"]);
    assert.equal(result.code, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /Refused to pay/);
    assert.match(result.stderr, /nothing was paid for this call/);
    assert.deepEqual(received, before);
  });

  test("arguments that are not a JSON object stop before anything is called", async () => {
    const before = { ...received };
    const result = await cli([baseUrl, "meta_tool", "symbol=BTC"]);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /not valid JSON/);
    assert.deepEqual(received, before);
  });

  test("a server that cannot be reached is named in the error", async () => {
    const result = await cli(["http://127.0.0.1:9"]);
    assert.equal(result.code, 1);
    assert.match(
      result.stderr,
      /^Could not connect to http:\/\/127\.0\.0\.1:9\/mcp: /,
    );
  });

  test("a server that refuses the client's MCP revision is explained", async () => {
    // What a server on revision 2026-07-28 answers when its owner has
    // switched off serving older clients.
    const modernOnly = createServer(async (req, res) => {
      const { id, params } = JSON.parse(await readBody(req));
      res.statusCode = 400;
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id,
          error: {
            code: -32022,
            message: `Unsupported protocol version: ${params.protocolVersion}`,
            data: {
              supported: ["2026-07-28"],
              requested: params.protocolVersion,
            },
          },
        }),
      );
    });
    await new Promise<void>((done) => modernOnly.listen(0, "127.0.0.1", done));
    const url = `http://127.0.0.1:${(modernOnly.address() as AddressInfo).port}`;
    try {
      for (const args of [[url], [url, "meta_tool"]]) {
        const result = await cli(args);
        assert.equal(result.code, 1);
        assert.match(
          result.stderr,
          /Could not connect to http:\/\/127\.0\.0\.1:\d+\/mcp: the server does not accept MCP revision \d{4}-\d{2}-\d{2}, the newest this client speaks \(it accepts only 2026-07-28\)/,
        );
        assert.doesNotMatch(result.stderr, /jsonrpc/);
      }
    } finally {
      await new Promise((done) => modernOnly.close(done));
    }
  });

  test("a cap per server stops the second call, and the payee is recorded", async () => {
    const capped = mkdtempSync(join(tmpdir(), "paidmcp-e2e-capped-"));
    try {
      mkdirSync(join(capped, ".paidmcp"));
      const config = JSON.parse(
        readFileSync(join(home, ".paidmcp", "config.json"), "utf8"),
      );
      writeFileSync(
        join(capped, ".paidmcp", "config.json"),
        JSON.stringify({
          ...config,
          maxPerServerDailyUsdt: 0.0015,
          confirmPayeeChange: true,
        }),
      );
      const before = received.meta;
      const first = await cli([baseUrl, "meta_tool"], capped);
      assert.equal(first.code, 0, first.stderr);
      const second = await cli([baseUrl, "meta_tool"], capped);
      assert.equal(second.code, 1);
      assert.match(
        second.stderr,
        /Daily cap for 127\.0\.0\.1:\d+ reached \(maxPerServerDailyUsdt=0\.0015, UTC day\)/,
      );
      assert.equal(received.meta, before + 1);

      const host = new URL(baseUrl).host;
      const payees = JSON.parse(
        readFileSync(join(capped, ".paidmcp", "payees.json"), "utf8"),
      );
      assert.deepEqual(payees.servers[host], {
        "eip155:84532": [PAY_TO.toLowerCase()],
      });
    } finally {
      rmSync(capped, { recursive: true, force: true });
    }
  });

  test("a sanctioned, a frozen or an unlisted payment address is refused", async () => {
    const before = { ...received };
    const cases: Array<[string, RegExp]> = [
      [
        "sanctioned_tool",
        /Refused: 0x098B716B8Aaf21512996dC57EB0615e2383E2f96 is on the US Treasury OFAC sanctions list \(SDN entry \d+, list of \d{4}-\d{2}-\d{2}\)/,
      ],
      [
        "frozen_tool",
        /Refused: 0x7a3b5C9d1E2f4a6B8c0D2e4F6a8B0c2D4e6F8a0b is frozen by the issuer of USDC on Base Sepolia/,
      ],
      [
        "rotated_tool",
        /Refused: 127\.0\.0\.1:\d+ asks to be paid at 0x5c4D3e2F1a0B9c8D7e6F5a4B3c2D1e0F9a8B7c6D on USDC on Base Sepolia, but its own wallet file \(http:\/\/127\.0\.0\.1:\d+\/\.well-known\/x402\) lists only 0x2f0e3a6b1c9d4e5f7a8b9c0d1e2f3a4b5c6d7e8f there/,
      ],
    ];
    for (const [tool, reason] of cases) {
      const result = await cli([baseUrl, tool]);
      assert.equal(result.code, 1, tool);
      assert.match(result.stderr, reason);
      assert.match(result.stderr, /nothing was paid for this call/);
    }
    assert.deepEqual(received, before);
    // What the server's file and the chain said is kept for a day.
    const cache = (name: string) =>
      JSON.parse(readFileSync(join(home, ".paidmcp", name), "utf8"));
    assert.ok(
      Object.keys(cache("seller-wallets.json").entries).includes(baseUrl),
    );
    assert.ok(
      Object.keys(cache("payee-checks.json").entries).some((key) =>
        key.includes(FROZEN_EVM_PAYEE.toLowerCase()),
      ),
    );
  });

  test("a payment that needs approval is refused when there is no terminal", async () => {
    const cautious = mkdtempSync(join(tmpdir(), "paidmcp-e2e-call-"));
    try {
      mkdirSync(join(cautious, ".paidmcp"));
      const config = JSON.parse(
        readFileSync(join(home, ".paidmcp", "config.json"), "utf8"),
      );
      writeFileSync(
        join(cautious, ".paidmcp", "config.json"),
        JSON.stringify({ ...config, confirmAboveUsdt: 0.0005 }),
      );
      const before = { ...received };
      const result = await cli([baseUrl, "meta_tool"], cautious);
      assert.equal(result.code, 1);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /there is no terminal to ask on/);
      assert.deepEqual(received, before);
    } finally {
      rmSync(cautious, { recursive: true, force: true });
    }
  });
});
