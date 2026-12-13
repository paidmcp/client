import { AsyncLocalStorage } from "node:async_hooks";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import type { PaymentRequirements } from "@x402/fetch";
import { z } from "zod";
import type { AcceptedAsset } from "../chains/chains.js";
import {
  DIRECTORY_URL,
  DirectorySource,
  type Listing,
  capOutcome,
  checkDirectoryUrl,
  listedPayeeRefusal,
  listedPriceRefusal,
  payableChains,
  searchTools,
} from "../directory/listings.js";
import { formatUsd, toAtomic } from "../money.js";
import { type SessionBudget, createPaymentClient } from "../payments/client.js";
import { confirmPayment } from "../payments/confirm.js";
import {
  type CallToolResult,
  type PaidUpstream,
  connectUpstream,
} from "../proxy/upstream.js";
import { log, openWallet } from "../proxy/wallet.js";
import { version } from "../version.js";

/** A connection nobody has used for this long is opened again before use. */
const IDLE_MS = 4 * 60_000;
const MAX_RESULTS = 25;
const MAX_TOOL_PAGES = 20;

const SearchInput = z.object({
  query: z.string().max(500).default(""),
  max_price_usd: z.number().positive().optional(),
  limit: z.number().int().min(1).max(MAX_RESULTS).default(10),
});
const DescribeInput = z.object({
  server: z.string().min(1),
  tool: z.string().min(1),
});
const CallInput = DescribeInput.extend({
  arguments: z.record(z.string(), z.unknown()).default({}),
});

const TOOLS = [
  {
    name: "search_paid_tools",
    description:
      "Search the PaidMCP directory of MCP tools that are paid per call. Returns matching tools with their server id, the listed price per call in US dollars, and what this wallet's spend caps do at that price. Searching is free and calls no tool.",
    inputSchema: {
      type: "object" as const,
      properties: {
        query: {
          type: "string",
          description:
            'What the tool should do, in a few words, e.g. "token price" or "solidity audit". Leave empty to list the cheapest tools.',
        },
        max_price_usd: {
          type: "number",
          description: "Only tools at or below this price per call.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: MAX_RESULTS,
          description: "How many results to return (default 10).",
        },
      },
    },
  },
  {
    name: "describe_paid_tool",
    description:
      "Get the input schema of a listed tool from its server, with its listed price. Free: the tool itself is not called. Use the server and tool names from search_paid_tools.",
    inputSchema: {
      type: "object" as const,
      properties: {
        server: { type: "string", description: "The server id." },
        tool: { type: "string", description: "The tool name." },
      },
      required: ["server", "tool"],
    },
  },
  {
    name: "call_paid_tool",
    description:
      "Call a tool on a listed server and pay its price per call from the user's local wallet. Tell the user the server, the tool and the price before the first call. A payment above the tool's listed price or above the wallet's spend caps is refused, and larger payments ask the user to approve first.",
    inputSchema: {
      type: "object" as const,
      properties: {
        server: { type: "string", description: "The server id." },
        tool: { type: "string", description: "The tool name." },
        arguments: {
          type: "object",
          description:
            "The tool's own arguments, as its input schema describes them.",
        },
      },
      required: ["server", "tool"],
    },
  },
];

const failure = (text: string): CallToolResult => ({
  isError: true,
  content: [{ type: "text", text }],
});

const success = (data: Record<string, unknown>): CallToolResult => ({
  content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
  structuredContent: data,
});

/**
 * One MCP server for the whole directory: the agent searches the listings,
 * reads a tool's schema and calls it, and every payment goes through the
 * same caps and approvals as a single-server proxy. On top of those, a
 * payment is refused when the server asks more than the tool's listed price.
 */
export async function runDirectory(
  options: { url?: string } = {},
): Promise<void> {
  const source = new DirectorySource(
    options.url ? checkDirectoryUrl(options.url) : DIRECTORY_URL,
  );
  const { cfg, signers, balances, ledger, payees, guard } = await openWallet();
  const walletChains = cfg.accepted.map((asset) => asset.key);
  const usd = (value: number) => formatUsd(toAtomic(value));

  const mcp = new Server(
    { name: "paidmcp-directory", version },
    {
      capabilities: { tools: {} },
      instructions:
        "Tools from the PaidMCP directory cost money per call. Search first, tell the user the server, the tool and the price, then call. Payments come from the user's local wallet and stay inside the spend caps the user set.",
    },
  );

  /** The session cap covers every server reached from this process. */
  const session: SessionBudget = { reservedAtomic: 0n };
  /** The listed price of the tool call a payment belongs to. */
  const callScope = new AsyncLocalStorage<{
    tool: string;
    listedAtomic: bigint | undefined;
  }>();

  function quoteCheck(amount: bigint): string | undefined {
    const scope = callScope.getStore();
    if (!scope) return "this payment does not belong to a listed tool call";
    return listedPriceRefusal(scope.tool, scope.listedAtomic, amount);
  }

  /**
   * Only to the listed wallet, when the listing names one for the chain,
   * as the directory lists it now (a connection outlives a refresh).
   */
  function payeeCheck(connected: Listing) {
    const origin = new URL(connected.baseUrl).origin;
    return async (requirement: PaymentRequirements, asset: AcceptedAsset) => {
      const listing =
        (await source.find(connected.id).catch(() => undefined)) ?? connected;
      return (
        listedPayeeRefusal(
          listing,
          requirement.network,
          String(requirement.payTo),
          asset.label,
        ) ??
        guard.check(requirement, asset, {
          server: listing.name,
          origin,
          listedPayTo: listing.payTo,
        })
      );
    };
  }

  type Connection = {
    baseUrl: string;
    upstream: Promise<PaidUpstream>;
    lastUsed: number;
    active: number;
    /** A call failed outright: the next call opens a new connection. */
    stale: boolean;
  };
  const connections = new Map<string, Connection>();

  const close = (connection: Connection) =>
    void connection.upstream
      .then((upstream) => upstream.client.close())
      .catch(() => undefined);

  function connectionFor(listing: Listing): Connection {
    const existing = connections.get(listing.id);
    if (existing) {
      const fresh =
        existing.baseUrl === listing.baseUrl &&
        !existing.stale &&
        (existing.active > 0 || Date.now() - existing.lastUsed < IDLE_MS);
      if (fresh) return existing;
      connections.delete(listing.id);
      // One still in use is closed when its last call ends.
      existing.stale = true;
      if (existing.active === 0) close(existing);
    }
    const host = new URL(listing.baseUrl).host;
    const connection: Connection = {
      baseUrl: listing.baseUrl,
      lastUsed: Date.now(),
      active: 0,
      stale: false,
      upstream: connectUpstream(listing.baseUrl, {
        onFailure: () => {
          connection.stale = true;
        },
        paymentClient: createPaymentClient({
          accepted: cfg.accepted,
          limits: cfg,
          signers,
          balances,
          ledger,
          confirm: (message) =>
            confirmPayment(mcp, message, cfg.confirmAboveUsdt),
          payee: `${listing.name} (${host})`,
          server: host,
          payees,
          log,
          session,
          quoteCheck,
          payeeCheck: payeeCheck(listing),
        }),
        maxPerCallUsdt: cfg.maxPerCallUsdt,
        log,
      }),
    };
    connections.set(listing.id, connection);
    // A failed connection is not kept, so the next call tries again.
    connection.upstream.catch(() => {
      if (connections.get(listing.id) === connection) {
        connections.delete(listing.id);
      }
    });
    return connection;
  }

  /** Runs `work` on the listing's connection, or explains why it cannot. */
  async function withUpstream(
    listing: Listing,
    work: (upstream: PaidUpstream) => Promise<CallToolResult>,
  ): Promise<CallToolResult> {
    const connection = connectionFor(listing);
    connection.active += 1;
    try {
      return await work(await connection.upstream);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      log(`${listing.id}: ${reason}`);
      return failure(
        `Could not reach "${listing.id}" at ${listing.baseUrl}/mcp: ${reason}. Nothing was paid.`,
      );
    } finally {
      connection.active -= 1;
      connection.lastUsed = Date.now();
      if (connection.stale && connection.active === 0) {
        if (connections.get(listing.id) === connection) {
          connections.delete(listing.id);
        }
        close(connection);
      }
    }
  }

  function capNote(listing: Listing, priceUsd: number): string {
    if (priceUsd === 0) return "free";
    const outcome = capOutcome(priceUsd, cfg);
    if (outcome === "refused") {
      return `refused: above the per-call cap of ${usd(cfg.maxPerCallUsdt)}`;
    }
    if (
      cfg.networkMode === "live" &&
      payableChains(listing, walletChains).length === 0
    ) {
      return `refused: this wallet does not pay on ${listing.chains.join(", ")}`;
    }
    return outcome === "approval"
      ? "asks the user to approve first"
      : "paid without a prompt";
  }

  async function search(args: unknown): Promise<CallToolResult> {
    const input = SearchInput.parse(args ?? {});
    const listings = await source.listings();
    const results = searchTools(listings, {
      query: input.query,
      maxPriceUsd: input.max_price_usd,
      limit: input.limit,
    }).map(({ listing, tool }) => ({
      server: listing.id,
      serverName: listing.name,
      tool: tool.name,
      description: tool.description,
      priceUsd: tool.priceUsdt,
      payWith: listing.chains,
      freeTrial: listing.trialSupported === true,
      withYourCaps: capNote(listing, tool.priceUsdt),
    }));
    return success({
      results,
      servers: listings.length,
      ...(cfg.networkMode === "test"
        ? {
            note: "This wallet is in test mode and pays only on testnets. Listed servers that charge on mainnet will be refused, with nothing paid; their free trial calls still work.",
          }
        : {}),
    });
  }

  async function findListed(args: { server: string; tool: string }) {
    const listing = await source.find(args.server);
    if (!listing) {
      return {
        error: failure(
          `No server with the id "${args.server}" is listed. Use search_paid_tools to find one.`,
        ),
      };
    }
    return {
      listing,
      listed: listing.tools.find((tool) => tool.name === args.tool),
    };
  }

  async function describe(args: unknown): Promise<CallToolResult> {
    const input = DescribeInput.parse(args);
    const found = await findListed(input);
    if (found.error) return found.error;
    const { listing, listed } = found;
    return withUpstream(listing, async (upstream) => {
      let cursor: string | undefined;
      for (let page = 0; page < MAX_TOOL_PAGES; page += 1) {
        const list = await upstream.client.listTools(
          cursor ? { cursor } : undefined,
        );
        const live = list.tools.find((tool) => tool.name === input.tool);
        if (live) {
          return success({
            server: listing.id,
            tool: live.name,
            description: live.description ?? listed?.description ?? "",
            inputSchema: live.inputSchema,
            ...(listed
              ? {
                  priceUsd: listed.priceUsdt,
                  withYourCaps: capNote(listing, listed.priceUsdt),
                }
              : {
                  note: "This tool has no listed price. It can be called if it is free; a payment request for it is refused.",
                }),
          });
        }
        cursor = list.nextCursor;
        if (!cursor) break;
      }
      return failure(
        `"${listing.id}" has no tool named "${input.tool}". Its listed tools are: ${listing.tools.map((tool) => tool.name).join(", ")}.`,
      );
    });
  }

  async function call(args: unknown): Promise<CallToolResult> {
    const input = CallInput.parse(args);
    const found = await findListed(input);
    if (found.error) return found.error;
    const { listing, listed } = found;
    await balances.refresh();
    return withUpstream(listing, (upstream) =>
      callScope.run(
        {
          tool: input.tool,
          listedAtomic: listed ? toAtomic(listed.priceUsdt) : undefined,
        },
        () =>
          upstream.callTool({ name: input.tool, arguments: input.arguments }),
      ),
    );
  }

  mcp.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

  mcp.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    try {
      if (name === "search_paid_tools") return await search(args);
      if (name === "describe_paid_tool") return await describe(args);
      if (name === "call_paid_tool") return await call(args);
      return failure(`Unknown tool: ${name}`);
    } catch (error) {
      const reason =
        error instanceof z.ZodError
          ? `Invalid arguments: ${error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; ")}`
          : error instanceof Error
            ? error.message
            : String(error);
      return failure(reason);
    }
  });

  const transport = new StdioServerTransport();
  process.stdin.on("end", () => process.exit(0));
  await mcp.connect(transport);
  log(`directory mode: listings from ${options.url ?? DIRECTORY_URL}`);
}
