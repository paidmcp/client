import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { type ClientEvmSigner, ExactEvmScheme } from "@x402/evm";
import { x402Client } from "@x402/fetch";
import type { PaymentRequired, PaymentRequirements } from "@x402/fetch";
import {
  ARBITRUM_NETWORK,
  BASE_NETWORK_MAINNET,
  BASE_NETWORK_TESTNET,
  MODE_DEFAULTS,
  OPTIMISM_NETWORK,
  PLASMA_DEFAULTS,
  PLASMA_NETWORK,
  POLYGON_NETWORK,
  SOLANA_MAINNET,
} from "../src/chains/chains.js";
import { toAtomic } from "../src/money.js";
import {
  refusalReason,
  selectRequirement,
  x402SpendControls,
} from "../src/payments/policy.js";
import {
  EVM_PAYEE,
  FEE_PAYER,
  SOL_PAYEE,
  SOL_USDC,
  SOL_WALLET,
  live,
  testnet,
  usdcOn,
} from "./helpers/fixtures.js";

const USDC_TEST = MODE_DEFAULTS.test.usdcAddress;
const USDC_LIVE = MODE_DEFAULTS.live.usdcAddress;

function req(overrides: Partial<PaymentRequirements>): PaymentRequirements {
  return {
    scheme: "exact",
    network: BASE_NETWORK_TESTNET,
    asset: USDC_TEST,
    amount: "1000",
    payTo: EVM_PAYEE,
    maxTimeoutSeconds: 60,
    extra: { name: "USDC", version: "2" },
    ...overrides,
  } as PaymentRequirements;
}

const rich = (network: string) => new Map([[network, 10n ** 12n]]);

describe("selectRequirement", () => {
  test("accepts USDC on the mode's Base network", () => {
    const chosen = selectRequirement([req({})], {
      accepted: testnet,
      maxPerCallAtomic: toAtomic(0.25),
      balances: rich(BASE_NETWORK_TESTNET),
    });
    assert.equal(chosen.amount, "1000");
  });

  test("refuses a token other than USDC/USDT0, even when cheap", () => {
    // 250000 units of an 8-decimal token would be worth far more than $0.25.
    const other = req({
      asset: "0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf",
      amount: "250000",
    });
    assert.throws(
      () =>
        selectRequirement([other], {
          accepted: testnet,
          maxPerCallAtomic: toAtomic(0.25),
          balances: rich(BASE_NETWORK_TESTNET),
        }),
      /token or network this client does not pay with/,
    );
  });

  test("ignores the unaccepted option and picks the accepted one", () => {
    const other = req({
      asset: "0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf",
      amount: "1",
    });
    const usdc = req({ amount: "5000" });
    const chosen = selectRequirement([other, usdc], {
      accepted: testnet,
      maxPerCallAtomic: toAtomic(0.25),
      balances: rich(BASE_NETWORK_TESTNET),
    });
    assert.equal(chosen.asset, USDC_TEST);
  });

  test("never pays on Plasma (mainnet) in test mode", () => {
    const plasma = req({
      network: PLASMA_NETWORK,
      asset: PLASMA_DEFAULTS.usdt0Address,
    });
    assert.throws(() =>
      selectRequirement([plasma], {
        accepted: testnet,
        maxPerCallAtomic: toAtomic(0.25),
        balances: rich(PLASMA_NETWORK),
      }),
    );
  });

  test("pays on Plasma in live mode", () => {
    const plasma = req({
      network: PLASMA_NETWORK,
      asset: PLASMA_DEFAULTS.usdt0Address,
    });
    const chosen = selectRequirement([plasma], {
      accepted: live,
      maxPerCallAtomic: toAtomic(0.25),
      balances: rich(PLASMA_NETWORK),
    });
    assert.equal(chosen.network, PLASMA_NETWORK);
  });

  test("refuses mainnet USDC in test mode and testnet USDC in live mode", () => {
    assert.throws(() =>
      selectRequirement(
        [req({ network: BASE_NETWORK_MAINNET, asset: USDC_LIVE })],
        {
          accepted: testnet,
          maxPerCallAtomic: toAtomic(0.25),
          balances: rich(BASE_NETWORK_MAINNET),
        },
      ),
    );
    assert.throws(() =>
      selectRequirement(
        [req({ network: BASE_NETWORK_MAINNET, asset: USDC_TEST })],
        {
          accepted: live,
          maxPerCallAtomic: toAtomic(0.25),
          balances: rich(BASE_NETWORK_MAINNET),
        },
      ),
    );
  });

  test("enforces the per-call cap", () => {
    assert.throws(
      () =>
        selectRequirement([req({ amount: String(toAtomic(0.26)) })], {
          accepted: testnet,
          maxPerCallAtomic: toAtomic(0.25),
          balances: rich(BASE_NETWORK_TESTNET),
        }),
      /per-call cap/,
    );
  });

  test("refuses long-lived authorizations, other schemes and bad payees", () => {
    for (const bad of [
      req({ maxTimeoutSeconds: 86_400 }),
      req({ scheme: "upto" }),
      req({ payTo: "not-an-address" }),
      req({ amount: "-5" }),
      req({ amount: "0" }),
    ]) {
      assert.throws(() =>
        selectRequirement([bad], {
          accepted: testnet,
          maxPerCallAtomic: toAtomic(0.25),
          balances: rich(BASE_NETWORK_TESTNET),
        }),
      );
    }
  });

  test("requires enough balance", () => {
    assert.throws(
      () =>
        selectRequirement([req({ amount: "5000" })], {
          accepted: testnet,
          maxPerCallAtomic: toAtomic(0.25),
          balances: new Map([[BASE_NETWORK_TESTNET, 4999n]]),
        }),
      /Insufficient balance/,
    );
  });
});

describe("x402SpendControls with the real x402 client", () => {
  const signer: ClientEvmSigner = {
    address: "0x1111111111111111111111111111111111111111",
    signTypedData: async () => `0x${"11".repeat(65)}`,
  };
  const liveCfg = { maxPerCallUsdt: 0.25, accepted: live };
  const paymentRequired = (requirement: PaymentRequirements) =>
    ({
      x402Version: 2,
      resource: { url: "mcp://tool/x" },
      accepts: [requirement],
    }) as unknown as PaymentRequired;
  const usdt0 = req({
    network: PLASMA_NETWORK,
    asset: PLASMA_DEFAULTS.usdt0Address,
    amount: "10000",
    extra: { name: "USDT0", version: "1" },
  });

  function client(controls?: ReturnType<typeof x402SpendControls>) {
    const c = new x402Client((_v, reqs) => reqs[0])
      .register(BASE_NETWORK_MAINNET, new ExactEvmScheme(signer))
      .register(PLASMA_NETWORK, new ExactEvmScheme(signer));
    if (controls) c.setSpendControls(controls);
    return c;
  }

  test("x402's defaults alone would refuse Plasma USDT0", async () => {
    await assert.rejects(
      client().createPaymentPayload(paymentRequired(usdt0)),
      /spendControls/,
    );
  });

  test("with the client's settings, Plasma USDT0 is paid in live mode", async () => {
    const payload = await client(
      x402SpendControls(liveCfg),
    ).createPaymentPayload(paymentRequired(usdt0));
    assert.equal(payload.accepted.network, PLASMA_NETWORK);
  });

  test("x402's cap follows maxPerCallUsdt instead of its $1 default", async () => {
    const usdc = (usd: number) =>
      req({
        network: BASE_NETWORK_MAINNET,
        asset: USDC_LIVE,
        amount: String(toAtomic(usd)),
        extra: { name: "USD Coin", version: "2" },
      });
    const generous = x402SpendControls({ ...liveCfg, maxPerCallUsdt: 6 });
    // $5 passes with maxPerCallUsdt=6 (x402's default would stop at $1)...
    await client(generous).createPaymentPayload(paymentRequired(usdc(5)));
    // ...and $0.30 is refused with maxPerCallUsdt=0.25.
    await assert.rejects(
      client(x402SpendControls(liveCfg)).createPaymentPayload(
        paymentRequired(usdc(0.3)),
      ),
      /maxAmountPerPayment/,
    );
  });
});

function liveReq(overrides: Partial<PaymentRequirements>): PaymentRequirements {
  return {
    scheme: "exact",
    network: BASE_NETWORK_MAINNET,
    asset: MODE_DEFAULTS.live.usdcAddress,
    amount: "1000",
    payTo: EVM_PAYEE,
    maxTimeoutSeconds: 60,
    extra: { name: "USD Coin", version: "2" },
    ...overrides,
  } as PaymentRequirements;
}

function solReq(overrides: Partial<PaymentRequirements> = {}) {
  return liveReq({
    network: SOLANA_MAINNET,
    asset: SOL_USDC,
    payTo: SOL_PAYEE,
    extra: { feePayer: FEE_PAYER },
    ...overrides,
  });
}

const richEverywhere = new Map(live.map((a) => [a.network, 10n ** 12n]));
const select = (
  requirements: PaymentRequirements[],
  balances: ReadonlyMap<string, bigint> = richEverywhere,
) =>
  selectRequirement(requirements, {
    accepted: live,
    maxPerCallAtomic: toAtomic(0.25),
    balances,
    ownAddresses: [SOL_WALLET],
  });

describe("selectRequirement across chains", () => {
  test("pays USDC on Polygon, Arbitrum and Optimism in live mode", () => {
    for (const network of [
      POLYGON_NETWORK,
      ARBITRUM_NETWORK,
      OPTIMISM_NETWORK,
    ]) {
      const chosen = select([liveReq({ network, asset: usdcOn(network) })]);
      assert.equal(chosen.network, network);
    }
  });

  test("never pays on mainnets in test mode", () => {
    for (const r of [
      liveReq({ network: POLYGON_NETWORK, asset: usdcOn(POLYGON_NETWORK) }),
      solReq(),
    ]) {
      assert.throws(
        () =>
          selectRequirement([r], {
            accepted: testnet,
            maxPerCallAtomic: toAtomic(0.25),
            balances: richEverywhere,
          }),
        /does not pay with/,
      );
    }
  });

  test("refuses another chain's USDC contract", () => {
    assert.throws(
      () =>
        select([
          liveReq({
            network: POLYGON_NETWORK,
            asset: usdcOn(ARBITRUM_NETWORK),
          }),
        ]),
      /does not pay with/,
    );
  });

  test("picks the cheapest option, and the earlier chain on a tie", () => {
    const base = liveReq({ amount: "1000" });
    const polygon = liveReq({
      network: POLYGON_NETWORK,
      asset: usdcOn(POLYGON_NETWORK),
      amount: "1000",
    });
    const solana = solReq({ amount: "900" });
    assert.equal(select([polygon, base]).network, BASE_NETWORK_MAINNET);
    assert.equal(select([polygon, base, solana]).network, SOLANA_MAINNET);
  });

  test("uses a chain that has the funds", () => {
    const balances = new Map([[POLYGON_NETWORK, 5000n]]);
    const chosen = select(
      [
        liveReq({}),
        liveReq({ network: POLYGON_NETWORK, asset: usdcOn(POLYGON_NETWORK) }),
      ],
      balances,
    );
    assert.equal(chosen.network, POLYGON_NETWORK);
    assert.throws(
      () => select([liveReq({}), solReq()], balances),
      /Insufficient balance for \$0\.001 in USDC on Base or USDC on Solana/,
    );
  });

  test("refuses other payment flows and the zero address as payee", () => {
    assert.equal(
      refusalReason(liveReq({ extra: { paymentFlow: "escrow" } }), {
        accepted: live,
      }),
      "unsupported payment flow",
    );
    assert.equal(
      refusalReason(liveReq({ payTo: `0x${"0".repeat(40)}` }), {
        accepted: live,
      }),
      "invalid payee",
    );
    assert.equal(
      refusalReason(liveReq({ extra: { paymentFlow: "authorization" } }), {
        accepted: live,
      }),
      undefined,
    );
  });
});

describe("Solana payment rules", () => {
  const reason = (r: PaymentRequirements) =>
    refusalReason(r, { accepted: live, ownAddresses: [SOL_WALLET] });

  test("says why an offer in an accepted token was refused", () => {
    assert.throws(
      () => select([solReq({ extra: {} })]),
      /refused \(USDC on Solana: missing or invalid fee payer\)\. No payment was made/,
    );
  });

  test("accepts USDC with a facilitator as fee payer", () => {
    assert.equal(reason(solReq()), undefined);
    assert.equal(select([solReq()]).network, SOLANA_MAINNET);
  });

  test("never lets the wallet be the fee payer", () => {
    assert.equal(
      reason(solReq({ extra: { feePayer: SOL_WALLET } })),
      "the fee payer is this wallet",
    );
    assert.equal(reason(solReq({ extra: {} })), "missing or invalid fee payer");
    assert.equal(
      reason(solReq({ extra: { feePayer: "0x1234" } })),
      "missing or invalid fee payer",
    );
  });

  test("checks the payee is a Solana address", () => {
    assert.equal(reason(solReq({ payTo: EVM_PAYEE })), "invalid payee");
  });

  test("compares mints exactly: base58 is case-sensitive", () => {
    assert.equal(
      reason(solReq({ asset: SOL_USDC.toLowerCase() })),
      "unsupported token or network",
    );
  });
});
