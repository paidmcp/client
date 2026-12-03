import { isAddress } from "@solana/kit";
import type { PaymentRequirements } from "@x402/fetch";
import { type AcceptedAsset, findAcceptedAsset } from "../chains/chains.js";
import { formatUsd, toAtomic } from "../money.js";

/** Longest authorization validity the client will sign, in seconds. */
export const MAX_TIMEOUT_SECONDS = 600;

const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const EVM_ZERO_ADDRESS = /^0x0{40}$/;

/**
 * Why the client will not sign this payment option, or undefined when it
 * may: the "exact" scheme with its plain authorization flow, an accepted
 * network + token, a positive whole amount, a valid payee for the chain and
 * a bounded validity window. On Solana the fee payer must be someone else
 * (the facilitator), so the user's wallet never pays or signs as fee payer.
 */
export function refusalReason(
  requirement: PaymentRequirements,
  opts: {
    accepted: readonly AcceptedAsset[];
    ownAddresses?: readonly string[];
  },
): string | undefined {
  if (requirement.scheme !== "exact") return "unsupported scheme";
  const flow = requirement.extra?.paymentFlow;
  if (flow != null && flow !== "authorization") {
    return "unsupported payment flow";
  }
  const asset = findAcceptedAsset(requirement, opts.accepted);
  if (!asset) return "unsupported token or network";
  if (!/^[0-9]+$/.test(String(requirement.amount))) return "invalid amount";
  if (BigInt(requirement.amount) <= 0n) return "invalid amount";
  const timeout = Number(requirement.maxTimeoutSeconds ?? 0);
  if (!Number.isFinite(timeout) || timeout > MAX_TIMEOUT_SECONDS) {
    return "validity window too long";
  }
  const payTo = String(requirement.payTo);
  if (asset.kind === "evm") {
    if (!EVM_ADDRESS.test(payTo) || EVM_ZERO_ADDRESS.test(payTo)) {
      return "invalid payee";
    }
    return undefined;
  }
  if (!isAddress(payTo)) return "invalid payee";
  const feePayer = requirement.extra?.feePayer;
  if (typeof feePayer !== "string" || !isAddress(feePayer)) {
    return "missing or invalid fee payer";
  }
  if (opts.ownAddresses?.includes(feePayer)) {
    return "the fee payer is this wallet";
  }
  return undefined;
}

/**
 * Picks the cheapest payment option the client is willing to sign (see
 * refusalReason) within the per-call cap and the wallet balance. Ties go to
 * the earlier accepted chain. Throws with a readable reason when nothing
 * qualifies.
 */
export function selectRequirement(
  requirements: PaymentRequirements[],
  opts: {
    accepted: readonly AcceptedAsset[];
    maxPerCallAtomic: bigint;
    balances: ReadonlyMap<string, bigint>;
    ownAddresses?: readonly string[];
  },
): PaymentRequirements {
  const candidates = requirements.filter(
    (r) => refusalReason(r, opts) === undefined,
  );
  if (candidates.length === 0) {
    // Options in a token the client pays with, refused for another reason.
    const refused = requirements
      .filter((r) => findAcceptedAsset(r, opts.accepted))
      .map(
        (r) =>
          `${findAcceptedAsset(r, opts.accepted)?.label}: ${refusalReason(r, opts)}`,
      );
    if (refused.length > 0) {
      throw new Error(
        `The server's payment request was refused (${[...new Set(refused)].join("; ")}). No payment was made.`,
      );
    }
    const offered = requirements
      .map((r) => `${r.scheme}/${r.network}/${String(r.asset)}`)
      .join(", ");
    throw new Error(
      `The server asked for payment in a token or network this client does not pay with (${offered || "none"}). Accepted: ${opts.accepted.map((a) => a.label).join(", ")}.`,
    );
  }
  const withinCap = candidates.filter(
    (r) => BigInt(r.amount) <= opts.maxPerCallAtomic,
  );
  if (withinCap.length === 0) {
    throw new Error(
      `The price is above your per-call cap (maxPerCallUsdt). Cheapest option: ${formatUsd(minAmount(candidates))}.`,
    );
  }
  const rank = (r: PaymentRequirements) =>
    opts.accepted.findIndex((a) => a.network === r.network);
  const affordable = withinCap
    .filter((r) => {
      const balance = opts.balances.get(r.network);
      return balance !== undefined && balance >= BigInt(r.amount);
    })
    .sort((a, b) => {
      const diff = BigInt(a.amount) - BigInt(b.amount);
      return diff !== 0n ? (diff < 0n ? -1 : 1) : rank(a) - rank(b);
    });
  if (affordable.length === 0) {
    const where = [...new Set(withinCap.map((r) => r.network))]
      .map((n) => opts.accepted.find((a) => a.network === n)?.label ?? n)
      .join(" or ");
    throw new Error(
      `Insufficient balance for ${formatUsd(minAmount(withinCap))} in ${where}. Fund your wallet (see "paidmcp wallet").`,
    );
  }
  return affordable[0];
}

function minAmount(requirements: PaymentRequirements[]): bigint {
  return requirements
    .map((r) => BigInt(r.amount))
    .reduce((a, b) => (a < b ? a : b));
}

/**
 * Settings for x402's built-in spend controls. They default to $1 per payment
 * and to the tokens x402 knows (USDC, not Plasma USDT0), which would block
 * payments the user allowed and silently refuse every USDT0 payment. Align
 * them with this client's policy: the cap is maxPerCallUsdt, and every
 * accepted token is allowed with that cap.
 */
export function x402SpendControls(cfg: {
  maxPerCallUsdt: number;
  accepted: readonly AcceptedAsset[];
}) {
  const cap = toAtomic(cfg.maxPerCallUsdt).toString();
  return {
    maxAmountPerPayment: `$${cfg.maxPerCallUsdt}`,
    allowedAssets: cfg.accepted.map((a) => ({
      network: a.network,
      asset: a.asset,
      maxAmountPerPayment: cap,
    })),
  };
}
