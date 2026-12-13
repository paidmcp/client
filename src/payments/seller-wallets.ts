import { isPayeeAddress, knownNetwork } from "../chains/chains.js";
import { DAY_MS, DayCache } from "./day-cache.js";

/**
 * A seller's own wallet file: `<origin>/.well-known/x402`. There is no
 * settled format for it. Files seen in the wild differ in layout, but embed
 * x402 payment requirements ({ network, payTo, ... }) somewhere in their
 * JSON. So the file is read conservatively: only objects that carry both a
 * string `payTo` and a network this client pays on, with an address valid
 * for that network, count. Everything else is ignored.
 *
 * It is a weaker signal than a directory listing: whoever controls the
 * server controls both its payment requests and this file. It catches a
 * payment request that was changed without the file (a compromised
 * payment middleware, a bad config), not a seller who changes both.
 */

/** Files larger than this are ignored. */
export const MAX_WALLET_FILE_BYTES = 256 * 1024;
/** Objects nested deeper than this are not read. */
export const MAX_WALLET_FILE_DEPTH = 8;
const MAX_NODES = 50_000;
const FETCH_TIMEOUT_MS = 3_000;
/** A server that could not be reached is asked again after an hour. */
const RETRY_MS = 60 * 60_000;

/** Subtrees that document the format rather than describe this seller. */
const SKIPPED_KEYS = new Set(["example", "examples", "sample", "samples"]);

/** Per network (CAIP-2 id), the addresses the seller says it is paid at. */
export type SellerPayees = Record<string, string[]>;

/**
 * Placeholder addresses that appear in documentation: one repeated
 * character (0x1111..., the Solana system program 1111...) and the usual
 * "dead" address. They never count as the seller's wallet.
 */
function isPlaceholder(address: string): boolean {
  const body = address.startsWith("0x") ? address.slice(2) : address;
  return (
    /^(.)\1*$/i.test(body) ||
    address.toLowerCase() === "0x000000000000000000000000000000000000dead"
  );
}

const normalize = (network: string, address: string) =>
  network.startsWith("eip155:") ? address.toLowerCase() : address;

/**
 * The payment addresses a wallet file names, per network. Reads at most
 * MAX_WALLET_FILE_DEPTH levels deep and skips example sections.
 */
export function sellerPayees(json: unknown): SellerPayees {
  const found = new Map<string, Set<string>>();
  let nodes = 0;
  const visit = (value: unknown, depth: number) => {
    if (depth > MAX_WALLET_FILE_DEPTH || nodes > MAX_NODES) return;
    if (value === null || typeof value !== "object") return;
    nodes += 1;
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }
    const record = value as Record<string, unknown>;
    const { payTo, network: name } = record;
    if (typeof payTo === "string" && typeof name === "string") {
      const network = knownNetwork(name);
      if (network && isPayeeAddress(network, payTo) && !isPlaceholder(payTo)) {
        const addresses = found.get(network) ?? new Set<string>();
        addresses.add(normalize(network, payTo));
        found.set(network, addresses);
      }
    }
    for (const [key, child] of Object.entries(record)) {
      if (!SKIPPED_KEYS.has(key.toLowerCase())) visit(child, depth + 1);
    }
  };
  visit(json, 0);
  return Object.fromEntries(
    [...found].map(([network, addresses]) => [network, [...addresses]]),
  );
}

/** What reading a wallet file gave: its payees, or none to compare with. */
type Lookup = { payees: SellerPayees } | { none: string };

/**
 * Reads sellers' wallet files, only ever from the origin of the server being
 * paid, and keeps what each one says for a day in ~/.paidmcp. A file that is
 * missing, unreadable, too large or names no wallet gives nothing to compare
 * with, and the payment goes ahead as it would without this check.
 */
export class SellerWallets {
  private readonly cache: DayCache<Lookup>;

  constructor(
    cachePath: string,
    private readonly deps: {
      fetch?: typeof fetch;
      now?: () => number;
    } = {},
  ) {
    this.cache = new DayCache(cachePath, { maxEntries: 500, now: deps.now });
  }

  /**
   * The addresses the seller's wallet file names on `network`, when `payTo`
   * is not one of them; undefined when it is, or when there is nothing to
   * compare with. Before going by a cached copy, the file is read again, so
   * a seller who just changed wallets is not refused for a day.
   */
  async mismatch(
    origin: string,
    network: string,
    payTo: string,
  ): Promise<string[] | undefined> {
    const cached = this.cache.get(origin);
    let lookup = cached ?? (await this.load(origin));
    if (cached && contradicts(lookup, network, payTo)) {
      const fresh = await this.fetchFile(origin);
      // A file that cannot be reached now keeps the copy read today.
      if (!unreachable(fresh)) {
        this.cache.set(origin, fresh);
        lookup = fresh;
      }
    }
    return contradicts(lookup, network, payTo)
      ? (lookup as { payees: SellerPayees }).payees[network]
      : undefined;
  }

  /** Fetches and caches the file at `<origin>/.well-known/x402`. */
  private async load(origin: string): Promise<Lookup> {
    const lookup = await this.fetchFile(origin);
    this.cache.set(origin, lookup, unreachable(lookup) ? RETRY_MS : DAY_MS);
    return lookup;
  }

  private async fetchFile(origin: string): Promise<Lookup> {
    const doFetch = this.deps.fetch ?? fetch;
    let response: Response;
    const signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
    try {
      response = await doFetch(`${origin}/.well-known/x402`, {
        headers: { accept: "application/json" },
        // Only the server being paid may speak for its wallet.
        redirect: "manual",
        signal,
      });
    } catch {
      return { none: "unreachable" };
    }
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => undefined);
      return { none: `HTTP ${response.status}` };
    }
    const declared = Number(response.headers.get("content-length") ?? "0");
    if (declared > MAX_WALLET_FILE_BYTES) {
      await response.body?.cancel().catch(() => undefined);
      return { none: "too large" };
    }
    let text: string;
    try {
      const body = await readLimited(response, MAX_WALLET_FILE_BYTES);
      if (body === undefined) return { none: "too large" };
      text = body;
    } catch {
      return { none: "unreachable" };
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return { none: "not JSON" };
    }
    const payees = sellerPayees(json);
    return Object.keys(payees).length > 0
      ? { payees }
      : { none: "names no wallet" };
  }
}

const unreachable = (lookup: Lookup) =>
  "none" in lookup && lookup.none === "unreachable";

/** Whether the file names wallets on `network`, and `payTo` is not one. */
function contradicts(lookup: Lookup, network: string, payTo: string): boolean {
  if (!("payees" in lookup)) return false;
  const listed = lookup.payees[network];
  if (!Array.isArray(listed) || listed.length === 0) return false;
  return !listed.includes(normalize(network, payTo));
}

/** The body as text, or undefined once it grows past `limit` bytes. */
async function readLimited(
  response: Response,
  limit: number,
): Promise<string | undefined> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      return undefined;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}
