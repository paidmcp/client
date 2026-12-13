import { AsyncLocalStorage } from "node:async_hooks";
import type { PaymentRequirements } from "@x402/fetch";
import type { AcceptedAsset } from "../chains/chains.js";
import { isLocalHost } from "../endpoint.js";
import { toAtomic } from "../money.js";
import type { PayeeGuard } from "../payments/payee-guard.js";
import {
  DIRECTORY_URL,
  DirectorySource,
  type Listing,
  checkDirectoryUrl,
  listedPayeeRefusal,
  listedPriceRefusal,
  listingAt,
} from "./listings.js";

/** After the directory could not be read, it is not asked again for this long. */
const RETRY_MS = 10 * 60_000;

/**
 * The payment checks of a single-server proxy (`run`, `call`). When the
 * server is listed in the directory, its payments get the same limits as in
 * directory mode: never more than the tool's listed price, and only to the
 * listed payment address. A server that is not listed, or a directory that
 * cannot be read, leaves only the checks every payment gets.
 */
export class SingleServerChecks {
  /** The tool call a payment belongs to. */
  readonly scope = new AsyncLocalStorage<string>();
  private readonly source: DirectorySource | undefined;
  private failedAt: number | undefined;
  private readonly origin: string;
  private readonly host: string;

  constructor(
    private readonly baseUrl: string,
    private readonly deps: {
      guard: PayeeGuard;
      log: (message: string) => void;
      /** Another directory.json to look the server up in. */
      directoryUrl?: string;
      now?: () => number;
    },
  ) {
    const url = new URL(baseUrl);
    this.origin = url.origin;
    this.host = url.host;
    // The public directory lists https servers only: a local server is
    // looked up only in a directory of your own.
    this.source =
      deps.directoryUrl !== undefined
        ? new DirectorySource(checkDirectoryUrl(deps.directoryUrl))
        : isLocalHost(url.hostname)
          ? undefined
          : new DirectorySource(DIRECTORY_URL);
  }

  /**
   * The server's listing, or undefined when it is not listed or the
   * directory cannot be read (said once in the log).
   */
  async listing(): Promise<Listing | undefined> {
    if (!this.source) return undefined;
    const now = (this.deps.now ?? Date.now)();
    if (this.failedAt !== undefined && now - this.failedAt < RETRY_MS) {
      return undefined;
    }
    try {
      return listingAt(await this.source.listings(), this.baseUrl);
    } catch (error) {
      if (this.failedAt === undefined) {
        this.deps.log(
          `${error instanceof Error ? error.message : String(error)}; until it can be read, the listed price and listed wallet of ${this.host} are not checked`,
        );
      }
      this.failedAt = now;
      return undefined;
    }
  }

  /** Reads the directory ahead of the first payment, and says what applies. */
  async announce(): Promise<void> {
    const listing = await this.listing();
    if (listing) {
      this.deps.log(
        `${this.host} is listed in the directory as "${listing.name}": payments are refused above its listed prices${listing.payTo ? " or to another wallet than its listed one" : ""}`,
      );
    }
  }

  /** For createPaymentClient's quoteCheck. */
  quoteCheck = async (amountAtomic: bigint): Promise<string | undefined> => {
    const tool = this.scope.getStore();
    if (tool === undefined) return undefined;
    const listing = await this.listing();
    if (!listing) return undefined;
    const listed = listing.tools.find((t) => t.name === tool);
    const refusal = listedPriceRefusal(
      tool,
      listed ? toAtomic(listed.priceUsdt) : undefined,
      amountAtomic,
    );
    return refusal && `${this.host} is listed in the directory, and ${refusal}`;
  };

  /** For createPaymentClient's payeeCheck. */
  payeeCheck = async (
    requirement: PaymentRequirements,
    asset: AcceptedAsset,
  ): Promise<string | undefined> => {
    const listing = await this.listing();
    const payTo = String(requirement.payTo);
    if (listing) {
      const refusal = listedPayeeRefusal(
        listing,
        requirement.network,
        payTo,
        asset.label,
      );
      if (refusal) return refusal;
    }
    return this.deps.guard.check(requirement, asset, {
      server: this.host,
      origin: this.origin,
      listedPayTo: listing?.payTo,
    });
  };
}
