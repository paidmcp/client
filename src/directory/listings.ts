import { z } from "zod";
import {
  CHAIN_KEYS,
  type ChainKey,
  isPayeeAddress,
  listedChainNetwork,
  sameAddress,
} from "../chains/chains.js";
import { isLocalHost, normalizeEndpoint } from "../endpoint.js";
import { formatUsd } from "../money.js";

/** The public directory of paid MCP servers. */
export const DIRECTORY_URL = "https://paidmcp.dev/directory.json";

/** How long a downloaded directory is used before it is read again. */
const CACHE_MS = 10 * 60_000;
const FETCH_TIMEOUT_MS = 10_000;
/** Far above the real file, far below anything that could exhaust memory. */
const MAX_BYTES = 5_000_000;

const ToolSchema = z.object({
  name: z.string().min(1),
  description: z.string().default(""),
  priceUsdt: z.number().nonnegative(),
});

const ListingSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  tagline: z.string().default(""),
  description: z.string().default(""),
  endpoint: z.string(),
  trialSupported: z.boolean().optional(),
  chains: z.array(z.string()).default([]),
  tools: z.array(ToolSchema).min(1),
  tags: z.array(z.string()).default([]),
  /** The server's payment address per chain: { "base": "0x..." }. */
  payTo: z.unknown().optional(),
});

export type ListedTool = z.infer<typeof ToolSchema>;
export type Listing = Omit<
  z.infer<typeof ListingSchema>,
  "endpoint" | "payTo"
> & {
  /** The endpoint's base URL, checked: https, or http on localhost. */
  baseUrl: string;
  /**
   * The listed payment address per network (CAIP-2 id, mainnet), when the
   * listing gives one. A payment on that network must go to that address.
   */
  payTo?: Record<string, string>;
};

/**
 * A listing's `payTo` ({ "<chain id>": "<address>" }) keyed by the network
 * it is paid on. Chains this client does not pay on, and addresses that are
 * not valid for their chain, are left out: a listing without a usable entry
 * behaves as one without payTo.
 */
function listedPayees(value: unknown): Record<string, string> | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const payees: Record<string, string> = {};
  for (const [chain, address] of Object.entries(value)) {
    const network = listedChainNetwork(chain);
    if (network && typeof address === "string") {
      if (isPayeeAddress(network, address)) payees[network] = address;
    }
  }
  return Object.keys(payees).length > 0 ? payees : undefined;
}

/**
 * The listings in a directory.json. An entry that is malformed, or whose
 * endpoint is not a plain https URL, is left out instead of failing the lot.
 */
export function parseDirectory(json: unknown): Listing[] {
  const entries = z.object({ mcps: z.array(z.unknown()) }).parse(json).mcps;
  const listings: Listing[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const parsed = ListingSchema.safeParse(entry);
    if (!parsed.success || seen.has(parsed.data.id)) continue;
    const { endpoint, payTo, ...listing } = parsed.data;
    try {
      const payees = listedPayees(payTo);
      listings.push({
        ...listing,
        baseUrl: normalizeEndpoint(endpoint),
        ...(payees ? { payTo: payees } : {}),
      });
      seen.add(listing.id);
    } catch {
      // not an endpoint this client will connect to
    }
  }
  return listings;
}

/** The directory address to read: https only, except on localhost. */
export function checkDirectoryUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`Invalid directory URL: ${value}`);
  }
  const secure =
    url.protocol === "https:" ||
    (url.protocol === "http:" && isLocalHost(url.hostname));
  if (!secure || url.username || url.password) {
    throw new Error(
      `Refusing directory URL ${value}: it decides which servers can be paid, so it must use https and carry no credentials.`,
    );
  }
  return url.toString();
}

/** Reads a directory over HTTP and keeps it for ten minutes. */
export class DirectorySource {
  private cached: { at: number; listings: Listing[] } | undefined;

  constructor(
    private readonly url: string = DIRECTORY_URL,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * The current listings. When the directory cannot be read, the last copy
   * is used; with no copy at all, the error is thrown.
   */
  async listings(): Promise<Listing[]> {
    if (this.cached && this.now() - this.cached.at < CACHE_MS) {
      return this.cached.listings;
    }
    try {
      const response = await fetch(this.url, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      // A redirect must not lead anywhere this client would not read from.
      if (response.url) checkDirectoryUrl(response.url);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const text = await response.text();
      if (text.length > MAX_BYTES) throw new Error("the file is too large");
      const listings = parseDirectory(JSON.parse(text));
      this.cached = { at: this.now(), listings };
      return listings;
    } catch (error) {
      if (this.cached) return this.cached.listings;
      throw new Error(
        `Could not read the directory at ${this.url}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async find(id: string): Promise<Listing | undefined> {
    return (await this.listings()).find((listing) => listing.id === id);
  }
}

/**
 * The listing of the server at `baseUrl` (as normalizeEndpoint returns it),
 * if it is listed.
 */
export function listingAt(
  listings: readonly Listing[],
  baseUrl: string,
): Listing | undefined {
  return listings.find((listing) => listing.baseUrl === baseUrl);
}

/**
 * Why a payment is refused under the listed price, or undefined to allow
 * it: a tool with no listed price is never paid for, and a quote above the
 * listed price is refused.
 */
export function listedPriceRefusal(
  tool: string,
  listedAtomic: bigint | undefined,
  amountAtomic: bigint,
): string | undefined {
  if (listedAtomic === undefined) {
    return `"${tool}" has no listed price in the directory, so nothing is paid for it`;
  }
  if (amountAtomic > listedAtomic) {
    return `the server asks ${formatUsd(amountAtomic)} for "${tool}", more than its listed price of ${formatUsd(listedAtomic)}`;
  }
  return undefined;
}

/**
 * Why a payment is refused under the listed payment address, or undefined
 * to allow it. A listing with no address for the payment's network sets no
 * limit.
 */
export function listedPayeeRefusal(
  listing: Pick<Listing, "name" | "payTo">,
  network: string,
  payTo: string,
  chain: string,
): string | undefined {
  const listed = listing.payTo?.[network];
  if (listed === undefined || sameAddress(network, listed, payTo)) {
    return undefined;
  }
  return `${listing.name} asks to be paid at ${payTo} on ${chain}, but its directory listing gives ${listed} as its wallet there`;
}

/** What the wallet's caps do with a price. */
export type CapOutcome = "auto" | "approval" | "refused";

export function capOutcome(
  priceUsd: number,
  caps: { maxPerCallUsdt: number; confirmAboveUsdt: number },
): CapOutcome {
  if (priceUsd > caps.maxPerCallUsdt) return "refused";
  if (priceUsd >= caps.confirmAboveUsdt) return "approval";
  return "auto";
}

/** The chains of a listing that this wallet pays on. */
export function payableChains(
  listing: Pick<Listing, "chains">,
  wallet: readonly ChainKey[],
): ChainKey[] {
  return CHAIN_KEYS.filter(
    (key) => listing.chains.includes(key) && wallet.includes(key),
  );
}

export type ToolMatch = {
  listing: Listing;
  tool: ListedTool;
  /** How many of the query's words matched. */
  matched: number;
  /** Where they matched: a tool's name counts most. */
  score: number;
};

const STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "for",
  "from",
  "in",
  "me",
  "of",
  "on",
  "or",
  "the",
  "to",
  "tool",
  "tools",
  "with",
]);

const words = (text: string) =>
  text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 1 && !STOP_WORDS.has(word));

/** The same word, or one a prefix of the other ("price", "prices"). */
const sameWord = (a: string, b: string) =>
  a === b ||
  (a.length >= 4 && b.startsWith(a)) ||
  (b.length >= 4 && a.startsWith(b));

const has = (list: string[], term: string) =>
  list.some((word) => sameWord(word, term));

/**
 * The listed tools that match a query. A tool that matches more of the
 * query's words comes first; among those, a word counts most in the tool's
 * name, then in its description, then anywhere on its server's listing, and
 * the cheaper tool wins a tie. An empty query matches every tool, cheapest
 * first.
 */
export function searchTools(
  listings: readonly Listing[],
  opts: { query?: string; maxPriceUsd?: number; limit?: number } = {},
): ToolMatch[] {
  const terms = [...new Set(words(opts.query ?? ""))];
  const matches: ToolMatch[] = [];
  for (const listing of listings) {
    const server = words(
      [listing.id, listing.name, listing.tagline, listing.description]
        .concat(listing.tags)
        .join(" "),
    );
    for (const tool of listing.tools) {
      if (opts.maxPriceUsd !== undefined && tool.priceUsdt > opts.maxPriceUsd) {
        continue;
      }
      const name = words(tool.name);
      const description = words(tool.description);
      const weights = terms.map((term): number =>
        has(name, term)
          ? 4
          : has(description, term)
            ? 2
            : has(server, term)
              ? 1
              : 0,
      );
      const matched = weights.filter((weight) => weight > 0).length;
      if (terms.length === 0 || matched > 0) {
        matches.push({
          listing,
          tool,
          matched,
          score: weights.reduce((total, weight) => total + weight, 0),
        });
      }
    }
  }
  return matches
    .sort(
      (a, b) =>
        b.matched - a.matched ||
        b.score - a.score ||
        a.tool.priceUsdt - b.tool.priceUsdt,
    )
    .slice(0, opts.limit ?? 10);
}
