import { ExactEvmScheme } from "@x402/evm";
import { x402Client } from "@x402/fetch";
import type { PaymentRequirements } from "@x402/fetch";
import { ExactSvmScheme } from "@x402/svm";
import type { BalanceCache } from "../chains/balances.js";
import { type AcceptedAsset, findAcceptedAsset } from "../chains/chains.js";
import type { Signers } from "../chains/keys.js";
import { formatUsd, toAtomic } from "../money.js";
import type { SpendLedger } from "./ledger.js";
import {
  refusalReason,
  selectRequirement,
  x402SpendControls,
} from "./policy.js";

export type SpendLimits = {
  maxPerCallUsdt: number;
  maxSessionUsdt: number;
  maxDailyUsdt: number;
  confirmAboveUsdt: number;
};

/**
 * The running total of one process. Payment clients that share a budget
 * share the session cap, as the directory proxy's clients do.
 */
export type SessionBudget = { reservedAtomic: bigint };

export type PaymentClientOptions = {
  accepted: readonly AcceptedAsset[];
  limits: SpendLimits;
  signers: Signers;
  balances: BalanceCache;
  ledger: SpendLedger;
  /** Asks the user to approve a payment at or above confirmAboveUsdt. */
  confirm: (message: string) => Promise<{ approved: boolean; reason: string }>;
  /** Who is paid, for the approval prompt. */
  payee: string;
  log: (message: string) => void;
  /** The session total to count against; a new one when omitted. */
  session?: SessionBudget;
  /**
   * An extra check on the amount about to be paid, run before anything is
   * reserved. Returns why the payment is refused, or undefined to allow it.
   */
  quoteCheck?: (amountAtomic: bigint) => string | undefined;
};

/**
 * The x402 client that signs every payment the proxy makes, on every
 * accepted chain. It enforces the client's policy in two places: the
 * selector picks only an option the policy allows (see selectRequirement),
 * and the pre-payment hook checks it again, reserves it against the
 * per-call, session and daily caps, and asks for approval above the
 * threshold. A reservation is released if signing fails or is declined.
 */
export function createPaymentClient(opts: PaymentClientOptions): x402Client {
  const { accepted, limits, signers, balances, ledger, log } = opts;
  const maxPerCallAtomic = toAtomic(limits.maxPerCallUsdt);
  const maxSessionAtomic = toAtomic(limits.maxSessionUsdt);
  const maxDailyAtomic = toAtomic(limits.maxDailyUsdt);
  const confirmAboveAtomic = toAtomic(limits.confirmAboveUsdt);
  const ownAddresses = [signers.evm.address, signers.svm?.address].filter(
    (a): a is NonNullable<typeof a> => Boolean(a),
  );
  const session = opts.session ?? { reservedAtomic: 0n };
  const reservations = new WeakMap<
    PaymentRequirements,
    { amount: bigint; day: string }
  >();

  const paymentClient = new x402Client((_version, requirements) =>
    selectRequirement(requirements, {
      accepted,
      maxPerCallAtomic,
      balances: balances.balances,
      ownAddresses,
    }),
  );
  const evmScheme = new ExactEvmScheme(signers.evm);
  for (const asset of accepted) {
    if (asset.kind === "evm") {
      paymentClient.register(asset.network, evmScheme);
    } else if (signers.svm) {
      paymentClient.register(
        asset.network,
        new ExactSvmScheme(signers.svm, { rpcUrl: asset.rpcUrl }),
      );
    }
  }
  paymentClient.setSpendControls(
    x402SpendControls({ maxPerCallUsdt: limits.maxPerCallUsdt, accepted }),
  );

  paymentClient.onBeforePaymentCreation(async (ctx) => {
    const requirement = ctx.selectedRequirements;
    const amount = BigInt(requirement.amount);
    // Checked again here because createPaymentPayload can also be reached
    // without the selector's filtering.
    const refusal = refusalReason(requirement, { accepted, ownAddresses });
    const asset = findAcceptedAsset(requirement, accepted);
    if (refusal || !asset) {
      return { abort: true, reason: `Refused: ${refusal}` };
    }
    if (amount > maxPerCallAtomic) {
      return {
        abort: true,
        reason: `${formatUsd(amount)} is above your per-call cap (maxPerCallUsdt)`,
      };
    }
    const quoteRefusal = opts.quoteCheck?.(amount);
    if (quoteRefusal) {
      return { abort: true, reason: `Refused: ${quoteRefusal}` };
    }
    // Reserve before anything awaits, so parallel calls cannot overshoot.
    if (session.reservedAtomic + amount > maxSessionAtomic) {
      return {
        abort: true,
        reason: `Session cap reached (maxSessionUsdt=${limits.maxSessionUsdt}). Restart the MCP server to reset it.`,
      };
    }
    const day = ledger.reserve(amount, maxDailyAtomic);
    if (!day) {
      return {
        abort: true,
        reason: `Daily cap reached (maxDailyUsdt=${limits.maxDailyUsdt}, UTC day).`,
      };
    }
    session.reservedAtomic += amount;
    reservations.set(requirement, { amount, day });

    if (amount >= confirmAboveAtomic) {
      const decision = await opts.confirm(
        `Pay ${formatUsd(amount)} in ${asset.label} to ${opts.payee}?`,
      );
      if (!decision.approved) {
        releaseReservation(requirement);
        return { abort: true, reason: decision.reason };
      }
    }
    return undefined;
  });
  paymentClient.onPaymentCreationFailure(async (ctx) => {
    releaseReservation(ctx.selectedRequirements);
    return undefined;
  });
  paymentClient.onAfterPaymentCreation(async (ctx) => {
    const amount = BigInt(ctx.selectedRequirements.amount);
    balances.spend(ctx.selectedRequirements.network, amount);
    const label =
      findAcceptedAsset(ctx.selectedRequirements, accepted)?.label ??
      ctx.selectedRequirements.network;
    log(
      `signed payment of ${formatUsd(amount)} in ${label}; session total ${formatUsd(session.reservedAtomic)}, today ${formatUsd(ledger.spentToday())}`,
    );
  });

  function releaseReservation(requirement: PaymentRequirements): void {
    const reservation = reservations.get(requirement);
    if (!reservation) return;
    reservations.delete(requirement);
    session.reservedAtomic -= reservation.amount;
    ledger.release(reservation.amount, reservation.day);
  }

  return paymentClient;
}

/**
 * x402's own spend-control errors name its internal options
 * ("spendControls.maxAmountPerPayment", or the per-asset
 * "spendControls.allowedAssets maxAmountPerPayment"). Point the user at the
 * setting they actually control instead.
 */
export function explainPaymentError(
  message: string,
  maxPerCallUsdt: number,
): string {
  return /spendControls\b.*\bmaxAmountPerPayment/.test(message)
    ? `The price is above your per-call cap (maxPerCallUsdt=${maxPerCallUsdt}). Raise "maxPerCallUsdt" in ~/.paidmcp/config.json to allow it.`
    : message;
}
