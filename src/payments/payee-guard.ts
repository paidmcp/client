import type { PaymentRequirements } from "@x402/fetch";
import type { AcceptedAsset } from "../chains/chains.js";
import { DayCache } from "./day-cache.js";
import { isFrozenPayee } from "./frozen.js";
import {
  SANCTIONS_LIST,
  oracleSanctioned,
  sanctionedEntry,
} from "./sanctions.js";
import { SellerWallets } from "./seller-wallets.js";

/** On-chain checks give up after this long, and the payment goes ahead. */
const RPC_TIMEOUT_MS = 5_000;

/** Who is being paid, for the checks that depend on the server. */
export type PayeeContext = {
  /** The server's name for messages: its host, or its listing's name. */
  server: string;
  /** The server's origin: its wallet file is read from here, and only here. */
  origin: string;
  /**
   * The listed payment address per network, when the server is listed with
   * one. It replaces the server's own wallet file on that network.
   */
  listedPayTo?: Record<string, string>;
};

/**
 * Checks the address a payment goes to before anything is signed. Each
 * returns why the payment is refused, or nothing:
 *
 * - sanctions: the address is on the OFAC SDN list bundled with the client,
 *   or the on-chain sanctions oracle of the chain lists it;
 * - frozen: the token's issuer froze the address (USDC blacklist, USDT0
 *   blocklist, a frozen Solana USDC account), so the money could never be
 *   spent;
 * - the seller's own wallet file (/.well-known/x402) names other addresses
 *   on that network, for servers with no listed address there.
 *
 * The listed address (directory.json payTo) is checked by the caller, which
 * knows the listing. When a chain's RPC or the wallet file cannot be read,
 * that check is skipped, never the payment refused for it. On-chain answers
 * are kept for a day per address, in ~/.paidmcp.
 */
export class PayeeGuard {
  private readonly status: DayCache<boolean>;

  constructor(
    private readonly deps: {
      sellerWallets: SellerWallets;
      statusCachePath: string;
      log: (message: string) => void;
      now?: () => number;
    },
  ) {
    this.status = new DayCache(deps.statusCachePath, { now: deps.now });
  }

  async check(
    requirement: PaymentRequirements,
    asset: AcceptedAsset,
    ctx: PayeeContext,
  ): Promise<string | undefined> {
    const payTo = String(requirement.payTo);
    const { network } = requirement;
    const chain = asset.label;

    const listed = sanctionedEntry(network, payTo);
    if (listed) {
      return `${payTo} is on the US Treasury OFAC sanctions list (SDN entry ${listed.uid}, list of ${SANCTIONS_LIST.published}). Paying it is against US law`;
    }

    const [sanctioned, frozen, sellerListed] = await Promise.all([
      this.onChain("sanctions oracle", asset, payTo, () =>
        oracleSanctioned(asset.rpcUrl, network, payTo, RPC_TIMEOUT_MS),
      ),
      this.onChain("frozen", asset, payTo, () =>
        isFrozenPayee(asset, payTo, RPC_TIMEOUT_MS),
      ),
      ctx.listedPayTo?.[network] === undefined
        ? this.deps.sellerWallets
            .mismatch(ctx.origin, network, payTo)
            .catch(() => undefined)
        : undefined,
    ]);
    if (sanctioned) {
      return `the on-chain sanctions oracle on ${chain} lists ${payTo} as sanctioned`;
    }
    if (frozen) {
      return `${payTo} is frozen by the issuer of ${chain}, so a payment to it could never be spent`;
    }
    if (sellerListed) {
      return `${ctx.server} asks to be paid at ${payTo} on ${chain}, but its own wallet file (${ctx.origin}/.well-known/x402) lists only ${sellerListed.join(", ")} there`;
    }
    return undefined;
  }

  /**
   * One on-chain yes/no about an address, cached for a day. When the RPC
   * fails, says that the check was skipped and answers no.
   */
  private async onChain(
    check: "sanctions oracle" | "frozen",
    asset: AcceptedAsset,
    payTo: string,
    ask: () => Promise<boolean> | undefined,
  ): Promise<boolean> {
    const address = asset.kind === "evm" ? payTo.toLowerCase() : payTo;
    const key = `${check}|${asset.network}|${asset.asset.toLowerCase()}|${address}`;
    const cached = this.status.get(key);
    if (typeof cached === "boolean") return cached;
    const asking = ask();
    if (!asking) return false;
    try {
      const answer = await asking;
      this.status.set(key, answer);
      return answer;
    } catch (error) {
      this.deps.log(
        `could not run the ${check === "frozen" ? "frozen-wallet" : "sanctions oracle"} check for ${payTo} on ${asset.label} (${error instanceof Error ? error.message : String(error)}); the check was skipped for this payment`,
      );
      return false;
    }
  }
}
