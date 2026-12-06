// The payment client is the one place every payment goes through. These
// tests drive the real x402 client with a stub signer and try to make it
// pay more than the user allowed.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import type { PaymentRequired, PaymentRequirements } from "@x402/fetch";
import { BalanceCache } from "../src/chains/balances.js";
import { BASE_NETWORK_MAINNET, SOLANA_MAINNET } from "../src/chains/chains.js";
import { toAtomic } from "../src/money.js";
import {
  type PaymentClientOptions,
  type SessionBudget,
  type SpendLimits,
  createPaymentClient,
  explainPaymentError,
} from "../src/payments/client.js";
import { SpendLedger } from "../src/payments/ledger.js";
import {
  EVM_PAYEE,
  SOL_PAYEE,
  SOL_USDC,
  SOL_WALLET,
  live,
  usdcOn,
} from "./helpers/fixtures.js";

const EVM_WALLET = "0x9858EfFD232B4033E47d90003D41EC34EcaEda94";

let dir: string;
let ledger: SpendLedger;
let signatures: number;
let failSigning: boolean;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "paidmcp-client-"));
  ledger = new SpendLedger(join(dir, "ledger.json"));
  signatures = 0;
  failSigning = false;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function client(
  limits: Partial<SpendLimits> = {},
  approve = true,
  prompts: string[] = [],
  extra: Pick<PaymentClientOptions, "session" | "quoteCheck"> = {},
) {
  const balances = new BalanceCache(live, { evm: EVM_WALLET });
  for (const a of live) balances.balances.set(a.network, 10n ** 12n);
  return createPaymentClient({
    accepted: live,
    limits: {
      maxPerCallUsdt: 0.25,
      maxSessionUsdt: 5,
      maxDailyUsdt: 10,
      confirmAboveUsdt: 1,
      ...limits,
    },
    signers: {
      evm: {
        address: EVM_WALLET,
        signTypedData: async () => {
          if (failSigning) throw new Error("signer unavailable");
          signatures += 1;
          return `0x${"11".repeat(65)}`;
        },
      },
      // Only its address is used before signing; no Solana payment is
      // signed in these tests.
      svm: { address: SOL_WALLET } as never,
    },
    balances,
    ledger,
    confirm: async (message) => {
      prompts.push(message);
      return { approved: approve, reason: "Payment was not approved." };
    },
    payee: "paid.example",
    log: () => {},
    ...extra,
  });
}

const base = (usd: number): PaymentRequirements =>
  ({
    scheme: "exact",
    network: BASE_NETWORK_MAINNET,
    asset: usdcOn(BASE_NETWORK_MAINNET),
    amount: String(toAtomic(usd)),
    payTo: EVM_PAYEE,
    maxTimeoutSeconds: 60,
    extra: { name: "USD Coin", version: "2" },
  }) as PaymentRequirements;

const pay = (c: ReturnType<typeof client>, ...accepts: PaymentRequirements[]) =>
  c.createPaymentPayload({
    x402Version: 2,
    resource: { url: "mcp://tool/x" },
    accepts,
  } as unknown as PaymentRequired);

describe("payment client caps", () => {
  test("never signs above the per-call cap, and says which setting to raise", async () => {
    const error = await pay(client(), base(0.26)).then(
      () => assert.fail("paid above the cap"),
      (e: Error) => e,
    );
    assert.match(
      explainPaymentError(error.message, 0.25),
      /^The price is above your per-call cap \(maxPerCallUsdt=0\.25\)\. Raise "maxPerCallUsdt"/,
    );
    assert.equal(signatures, 0);
    assert.equal(ledger.spentToday(), 0n);
  });

  test("stops at the session cap, counting every signed payment", async () => {
    const c = client({ maxSessionUsdt: 0.25 });
    await pay(c, base(0.1));
    await pay(c, base(0.1));
    await assert.rejects(pay(c, base(0.1)), /Session cap reached/);
    assert.equal(signatures, 2);
    assert.equal(ledger.spentToday(), toAtomic(0.2));
  });

  test("the daily cap is shared by every proxy on the machine", async () => {
    await pay(client({ maxDailyUsdt: 0.15 }), base(0.1));
    // A second proxy (fresh session) sees the same daily ledger.
    await assert.rejects(
      pay(client({ maxDailyUsdt: 0.15 }), base(0.1)),
      /Daily cap reached/,
    );
    assert.equal(signatures, 1);
  });

  test("parallel calls cannot overshoot the session cap", async () => {
    const c = client({ maxSessionUsdt: 0.25 });
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, () => pay(c, base(0.1))),
    );
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 2);
    assert.equal(signatures, 2);
  });
});

describe("payment clients of one directory proxy", () => {
  test("clients that share a session budget share the session cap", async () => {
    const session: SessionBudget = { reservedAtomic: 0n };
    const limits = { maxSessionUsdt: 0.25 };
    const first = client(limits, true, [], { session });
    const second = client(limits, true, [], { session });
    await pay(first, base(0.1));
    await pay(second, base(0.1));
    await assert.rejects(pay(first, base(0.1)), /Session cap reached/);
    await assert.rejects(pay(second, base(0.1)), /Session cap reached/);
    assert.equal(signatures, 2);
    assert.equal(session.reservedAtomic, toAtomic(0.2));
  });

  test("a refused quote is not signed and reserves nothing", async () => {
    const session: SessionBudget = { reservedAtomic: 0n };
    const seen: bigint[] = [];
    const c = client({}, true, [], {
      session,
      quoteCheck: (amount) => {
        seen.push(amount);
        return amount > toAtomic(0.01) ? "above the listed price" : undefined;
      },
    });
    await assert.rejects(pay(c, base(0.02)), /Refused: above the listed price/);
    assert.equal(signatures, 0);
    assert.equal(session.reservedAtomic, 0n);
    assert.equal(ledger.spentToday(), 0n);
    await pay(c, base(0.01));
    assert.equal(signatures, 1);
    assert.deepEqual(seen, [toAtomic(0.02), toAtomic(0.01)]);
  });
});

describe("payment client approvals and failures", () => {
  test("asks before paying at or above confirmAboveUsdt, naming token and payee", async () => {
    const prompts: string[] = [];
    await pay(client({ confirmAboveUsdt: 0.05 }, true, prompts), base(0.05));
    assert.deepEqual(prompts, ["Pay $0.05 in USDC on Base to paid.example?"]);
    assert.equal(signatures, 1);
  });

  test("a declined payment is not signed and frees its reservation", async () => {
    await assert.rejects(
      pay(client({ confirmAboveUsdt: 0.05 }, false), base(0.1)),
      /not approved/,
    );
    assert.equal(signatures, 0);
    assert.equal(ledger.spentToday(), 0n);
  });

  test("a payment that fails to sign frees its reservation", async () => {
    failSigning = true;
    await assert.rejects(pay(client(), base(0.1)), /signer unavailable/);
    assert.equal(ledger.spentToday(), 0n);
  });
});

describe("payment client refusals", () => {
  test("refuses a token it does not pay with, even when it is cheaper", async () => {
    const usds = {
      ...base(0.01),
      network: "eip155:42161",
      // Sperax USDs on Arbitrum: in x402's table, but 18 decimals.
      asset: "0xD74f5255D557944cf7Dd0E45FF521520002D5748",
      amount: "250000",
    } as PaymentRequirements;
    await assert.rejects(pay(client(), usds), /does not pay with/);
    assert.equal(signatures, 0);
  });

  test("refuses a Solana payment that would make this wallet the fee payer", async () => {
    const own = {
      ...base(0.01),
      network: SOLANA_MAINNET,
      asset: SOL_USDC,
      payTo: SOL_PAYEE,
      extra: { feePayer: SOL_WALLET },
    } as PaymentRequirements;
    await assert.rejects(pay(client(), own), /fee payer is this wallet/);
    assert.equal(ledger.spentToday(), 0n);
  });
});
