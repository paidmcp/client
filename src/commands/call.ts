import { createInterface } from "node:readline/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { SingleServerChecks } from "../directory/listed-server.js";
import { normalizeEndpoint } from "../endpoint.js";
import { formatUsd, toAtomic } from "../money.js";
import { type SessionBudget, createPaymentClient } from "../payments/client.js";
import { connectReason } from "../proxy/revision.js";
import { type CallToolResult, connectUpstream } from "../proxy/upstream.js";
import { log, openWallet } from "../proxy/wallet.js";
import { version } from "../version.js";
import { type ToolPrice, fetchToolPrices } from "./prices.js";

type ListedTool = Awaited<ReturnType<Client["listTools"]>>["tools"][number];

/** The tool arguments from the command line: a JSON object, or none. */
export function parseToolArguments(text?: string): Record<string, unknown> {
  if (text === undefined || text.trim() === "") return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(
      `The arguments are not valid JSON: ${text}\nPass one JSON object in single quotes, like '{"symbol":"BTC"}'.`,
    );
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(
      `The arguments must be one JSON object, like '{"symbol":"BTC"}'.`,
    );
  }
  return parsed as Record<string, unknown>;
}

/** A tool's arguments in one line: "symbol (string), limit? (number)". */
function argumentSummary(tool: ListedTool): string {
  const properties = (tool.inputSchema.properties ?? {}) as Record<
    string,
    { type?: unknown }
  >;
  const required = new Set(tool.inputSchema.required ?? []);
  const names = Object.keys(properties);
  if (names.length === 0) return "no arguments";
  return names
    .map((name) => {
      const type = properties[name]?.type;
      return `${name}${required.has(name) ? "" : "?"}${typeof type === "string" ? ` (${type})` : ""}`;
    })
    .join(", ");
}

/**
 * A server's tools as lines to print: name, the listed price when the
 * server publishes one, the arguments (a "?" marks an optional one) and the
 * description.
 */
export function toolLines(
  tools: readonly ListedTool[],
  prices: readonly ToolPrice[] | undefined,
): string[] {
  if (tools.length === 0) return ["The server lists no tools."];
  const priceOf = new Map(prices?.map((tool) => [tool.name, tool.priceUsdt]));
  return tools.flatMap((tool) => {
    const price = priceOf.get(tool.name);
    const cost =
      price === undefined
        ? ""
        : price > 0
          ? `  ${formatUsd(toAtomic(price))} per call`
          : "  free";
    return [
      `${tool.name}${cost}`,
      `  arguments: ${argumentSummary(tool)}`,
      ...(tool.description ? [`  ${tool.description}`] : []),
    ];
  });
}

/** What a tool returned, as text for the terminal. */
export function resultText(result: CallToolResult): string {
  const content = Array.isArray(result.content) ? result.content : [];
  const parts = content.map((item: { type?: string; text?: unknown }) =>
    item.type === "text" && typeof item.text === "string"
      ? item.text
      : `[${item.type ?? "unknown"} content, not shown]`,
  );
  if (parts.length === 0 && result.structuredContent !== undefined) {
    return JSON.stringify(result.structuredContent, null, 2);
  }
  return parts.join("\n");
}

type Terminal = {
  input: NodeJS.ReadableStream & { isTTY?: boolean };
  output: NodeJS.WritableStream & { isTTY?: boolean };
};

/**
 * Asks for approval on the terminal. Like the proxy, it never approves on
 * its own: with no terminal to ask on, the payment is refused.
 */
export async function confirmAtTerminal(
  message: string,
  confirmAboveUsdt: number,
  terminal: Terminal = { input: process.stdin, output: process.stderr },
): Promise<{ approved: boolean; reason: string }> {
  if (!terminal.input.isTTY || !terminal.output.isTTY) {
    return {
      approved: false,
      reason: `This payment needs your approval (it is at or above confirmAboveUsdt=${confirmAboveUsdt}), and there is no terminal to ask on. Run the command in a terminal, or raise "confirmAboveUsdt" in ~/.paidmcp/config.json to allow payments of this size without a prompt.`,
    };
  }
  const readline = createInterface(terminal);
  try {
    const answer = await readline.question(`${message} [y/N] `);
    return {
      approved: /^y(es)?$/i.test(answer.trim()),
      reason: "Payment was not approved.",
    };
  } finally {
    readline.close();
  }
}

/** Says which server could not be reached, in place of a bare "fetch failed". */
async function reaching<T>(
  baseUrl: string,
  connecting: Promise<T>,
): Promise<T> {
  try {
    return await connecting;
  } catch (error) {
    throw new Error(
      `Could not connect to ${baseUrl}/mcp: ${connectReason(error)}`,
    );
  }
}

/** Lists a server's tools. Free: nothing is called and no wallet is needed. */
async function listTools(baseUrl: string): Promise<number> {
  const client = new Client(
    { name: "paidmcp-call", version },
    { capabilities: {} },
  );
  // A server may answer the event stream with an error; listing does not need it.
  client.onerror = () => {};
  await reaching(
    baseUrl,
    client.connect(
      new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`)),
    ),
  );
  try {
    const [{ tools }, prices] = await Promise.all([
      client.listTools(),
      fetchToolPrices(baseUrl),
    ]);
    for (const line of toolLines(tools, prices)) console.log(line);
    if (tools.length > 0) {
      console.error(
        `\nCall one with: npx paidmcp-client call ${baseUrl} <tool> '<json arguments>'${prices ? "" : "\nThis server publishes no price list: the price of a call is in its answer, and your caps apply before anything is paid."}`,
      );
    }
    return 0;
  } finally {
    await client.close().catch(() => {});
  }
}

/**
 * `call <endpoint> [tool] [arguments]`: without a tool, lists the server's
 * tools. With one, makes a single call and pays for it like the proxy does:
 * same wallet, caps, daily ledger and checks, with approval asked on the
 * terminal. The result goes to stdout and everything else to stderr.
 * Returns the process exit code.
 */
export async function runCall(
  endpoint: string,
  tool?: string,
  argumentsJson?: string,
  options: { directoryUrl?: string } = {},
): Promise<number> {
  const baseUrl = normalizeEndpoint(endpoint);
  if (!tool) return listTools(baseUrl);

  const toolArguments = parseToolArguments(argumentsJson);
  const host = new URL(baseUrl).host;
  const { cfg, signers, balances, ledger, payees, guard } = await openWallet();
  const session: SessionBudget = { reservedAtomic: 0n };
  const checks = new SingleServerChecks(baseUrl, {
    guard,
    log,
    directoryUrl: options.directoryUrl,
  });

  const paymentClient = createPaymentClient({
    accepted: cfg.accepted,
    limits: cfg,
    signers,
    balances,
    ledger,
    confirm: (message) => confirmAtTerminal(message, cfg.confirmAboveUsdt),
    payee: host,
    payees,
    log,
    session,
    quoteCheck: checks.quoteCheck,
    payeeCheck: checks.payeeCheck,
  });
  const upstream = await reaching(
    baseUrl,
    connectUpstream(baseUrl, {
      paymentClient,
      maxPerCallUsdt: cfg.maxPerCallUsdt,
      log,
    }),
  );

  try {
    const result = await checks.scope.run(tool, () =>
      upstream.callTool({ name: tool, arguments: toolArguments }),
    );
    const text = resultText(result);
    if (result.isError) console.error(text);
    else console.log(text);
    if (session.reservedAtomic === 0n) log("nothing was paid for this call");
    return result.isError ? 1 : 0;
  } finally {
    await upstream.client.close().catch(() => {});
  }
}
