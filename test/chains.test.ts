import assert from "node:assert/strict";
import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import { createKeyPairSignerFromPrivateKeyBytes } from "@solana/kit";
import type { PaymentRequirements } from "@x402/fetch";
import {
  BalanceCache,
  associatedTokenAccount,
  evmTokenBalance,
  solanaTokenBalance,
} from "../src/balances.js";
import { resolveConfig } from "../src/config.js";
import {
  ARBITRUM_NETWORK,
  BASE_NETWORK_MAINNET,
  MODE_DEFAULTS,
  OPTIMISM_NETWORK,
  POLYGON_NETWORK,
  SOLANA_DEVNET,
  SOLANA_MAINNET,
  acceptedAssets,
  refusalReason,
  selectRequirement,
  toAtomic,
} from "../src/policy.js";
import { deriveSolanaPrivateKey, slip10Ed25519 } from "../src/solana-key.js";

const SEED =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const SOL_WALLET = "HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk";
const SOL_USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const FEE_PAYER = "2wmVCSfPxGPjrnMMn7rchp4uaeoTqN39mXFC2zhPdri9";
const SOL_PAYEE = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const EVM_PAYEE = "0x2222222222222222222222222222222222222222";

const live = acceptedAssets({ networkMode: "live" });
const test_ = acceptedAssets({ networkMode: "test" });
const usdcOn = (network: string) =>
  live.find((a) => a.network === network)!.asset;

function req(overrides: Partial<PaymentRequirements>): PaymentRequirements {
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
  return req({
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

describe("Solana key derivation (SLIP-0010, ed25519)", () => {
  test("matches the SLIP-0010 test vector 1", () => {
    const seed = Buffer.from("000102030405060708090a0b0c0d0e0f", "hex");
    const hex = (path: number[]) =>
      Buffer.from(slip10Ed25519(seed, path)).toString("hex");
    assert.equal(
      hex([]),
      "2b4be7f19ee27bbf30c667b642d5f4aa69fd169872f8fc3059c08ebae2eb19e7",
    );
    assert.equal(
      hex([0]),
      "68e0fe46dfb67e368c75379acec591dad19df3cde26e63b93a8e704f1dade7a3",
    );
    assert.equal(
      hex([0, 1, 2]),
      "92a5b23c0b8a99e37d07df3fb9966917f5d06e02ddbd909c7e184371463e9fc9",
    );
  });

  test("gives the same address as Phantom, Solflare and Tether WDK", async () => {
    const signer = await createKeyPairSignerFromPrivateKeyBytes(
      deriveSolanaPrivateKey(SEED),
    );
    assert.equal(signer.address, SOL_WALLET);
  });
});

describe("chains", () => {
  test("live mode pays on Base, Polygon, Arbitrum, Optimism, Plasma and Solana", () => {
    assert.deepEqual(
      live.map((a) => a.key),
      ["base", "polygon", "arbitrum", "optimism", "plasma", "solana"],
    );
  });

  test("test mode pays on testnets only", () => {
    assert.deepEqual(
      test_.map((a) => a.network),
      [MODE_DEFAULTS.test.baseNetwork, SOLANA_DEVNET],
    );
  });

  test("the token contracts are the ones x402 itself knows", async () => {
    const { DEFAULT_ASSETS: evm } = await import("@x402/evm");
    const { DEFAULT_ASSETS: svm } = await import("@x402/svm");
    for (const asset of [...live, ...test_].filter((a) => a.key !== "plasma")) {
      const table = (asset.kind === "evm" ? evm : svm) as unknown as Record<
        string,
        Array<{ asset: string; decimals: number; symbol: string }>
      >;
      const known = table[asset.network]?.find((a) => a.asset === asset.asset);
      assert.ok(known, `${asset.label} is not in x402's table`);
      assert.equal(known.decimals, 6);
      assert.equal(known.symbol, "USDC");
    }
  });
});

describe("selectRequirement across chains", () => {
  test("pays USDC on Polygon, Arbitrum and Optimism in live mode", () => {
    for (const network of [
      POLYGON_NETWORK,
      ARBITRUM_NETWORK,
      OPTIMISM_NETWORK,
    ]) {
      const chosen = select([req({ network, asset: usdcOn(network) })]);
      assert.equal(chosen.network, network);
    }
  });

  test("never pays on mainnets in test mode", () => {
    for (const r of [
      req({ network: POLYGON_NETWORK, asset: usdcOn(POLYGON_NETWORK) }),
      solReq(),
    ]) {
      assert.throws(
        () =>
          selectRequirement([r], {
            accepted: test_,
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
          req({ network: POLYGON_NETWORK, asset: usdcOn(ARBITRUM_NETWORK) }),
        ]),
      /does not pay with/,
    );
  });

  test("picks the cheapest option, and the earlier chain on a tie", () => {
    const base = req({ amount: "1000" });
    const polygon = req({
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
        req({}),
        req({ network: POLYGON_NETWORK, asset: usdcOn(POLYGON_NETWORK) }),
      ],
      balances,
    );
    assert.equal(chosen.network, POLYGON_NETWORK);
    assert.throws(
      () => select([req({}), solReq()], balances),
      /Insufficient balance for \$0\.001 in USDC on Base or USDC on Solana/,
    );
  });

  test("refuses other payment flows and the zero address as payee", () => {
    assert.equal(
      refusalReason(req({ extra: { paymentFlow: "escrow" } }), {
        accepted: live,
      }),
      "unsupported payment flow",
    );
    assert.equal(
      refusalReason(req({ payTo: `0x${"0".repeat(40)}` }), { accepted: live }),
      "invalid payee",
    );
    assert.equal(
      refusalReason(req({ extra: { paymentFlow: "authorization" } }), {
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

describe("balances", () => {
  let rpc: HttpServer;
  let url = "";
  const calls: Array<{ method: string; params: unknown[] }> = [];
  let tokenAccount: unknown = null;

  before(async () => {
    rpc = createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      const m = JSON.parse(body);
      calls.push({ method: m.method, params: m.params });
      const result =
        m.method === "eth_call"
          ? `0x${1234567n.toString(16).padStart(64, "0")}`
          : { context: { slot: 1 }, value: tokenAccount };
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }));
    });
    await new Promise<void>((r) => rpc.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${(rpc.address() as AddressInfo).port}`;
  });
  after(() => rpc.close());

  test("reads an ERC-20 balance with balanceOf", async () => {
    calls.length = 0;
    const owner = "0x9858EfFD232B4033E47d90003D41EC34EcaEda94";
    assert.equal(
      await evmTokenBalance(url, usdcOn(POLYGON_NETWORK), owner),
      1234567n,
    );
    const [{ params }] = calls as unknown as Array<{
      params: [{ to: string; data: string }, string];
    }>;
    assert.equal(params[0].to, usdcOn(POLYGON_NETWORK));
    assert.equal(
      params[0].data,
      `0x70a08231${"0".repeat(24)}${owner.slice(2).toLowerCase()}`,
    );
  });

  test("reads the Solana associated token account; a missing or reassigned one holds 0", async () => {
    calls.length = 0;
    tokenAccount = null;
    assert.equal(await solanaTokenBalance(url, SOL_USDC, SOL_WALLET), 0n);
    assert.equal(
      (calls[0].params as string[])[0],
      await associatedTokenAccount(SOL_WALLET, SOL_USDC),
    );
    const parsed = (mint: string, owner: string) => ({
      data: {
        parsed: { info: { mint, owner, tokenAmount: { amount: "7500000" } } },
      },
    });
    tokenAccount = parsed(SOL_USDC, SOL_WALLET);
    assert.equal(await solanaTokenBalance(url, SOL_USDC, SOL_WALLET), 7500000n);
    // Owner reassigned (SPL SetAuthority): not spendable by this wallet.
    tokenAccount = parsed(SOL_USDC, SOL_PAYEE);
    assert.equal(await solanaTokenBalance(url, SOL_USDC, SOL_WALLET), 0n);
    // A different mint means the RPC answered for another account.
    tokenAccount = parsed(usdcOn(BASE_NETWORK_MAINNET), SOL_WALLET);
    await assert.rejects(solanaTokenBalance(url, SOL_USDC, SOL_WALLET));
  });

  test("the cache refreshes in parallel, at most once per TTL", async () => {
    let now = 0;
    const assets = acceptedAssets({
      networkMode: "live",
      networks: ["base", "polygon"],
      rpcUrls: { base: url, polygon: url },
    });
    const cache = new BalanceCache(
      assets,
      { evm: "0x9858EfFD232B4033E47d90003D41EC34EcaEda94" },
      15_000,
      () => now,
    );
    calls.length = 0;
    now = 20_000;
    await Promise.all([cache.refresh(), cache.refresh()]);
    assert.equal(calls.length, 2);
    assert.equal(cache.balances.get(POLYGON_NETWORK), 1234567n);
    now += 10_000;
    await cache.refresh();
    assert.equal(calls.length, 2);
    cache.spend(POLYGON_NETWORK, 1000n);
    assert.equal(cache.balances.get(POLYGON_NETWORK), 1233567n);
    now += 10_000;
    await cache.refresh();
    assert.equal(calls.length, 4);
  });
});

describe("config", () => {
  const base = { seedPhrase: SEED, networkMode: "live" };

  test("networks limits the chains, in the client's order", () => {
    const cfg = resolveConfig({ ...base, networks: ["solana", "polygon"] });
    assert.deepEqual(
      cfg.accepted.map((a) => a.key),
      ["polygon", "solana"],
    );
  });

  test("rpcUrls and the older baseRpcUrl/plasmaRpcUrl override RPCs", () => {
    const cfg = resolveConfig({
      ...base,
      baseRpcUrl: "https://base.example",
      plasmaRpcUrl: "https://plasma.example",
      rpcUrls: {
        solana: "https://sol.example",
        polygon: "http://localhost:8545",
      },
    });
    const rpc = Object.fromEntries(cfg.accepted.map((a) => [a.key, a.rpcUrl]));
    assert.equal(rpc.base, "https://base.example");
    assert.equal(rpc.plasma, "https://plasma.example");
    assert.equal(rpc.solana, "https://sol.example");
    assert.equal(rpc.polygon, "http://localhost:8545");
    assert.equal(rpc.arbitrum, "https://arb1.arbitrum.io/rpc");
  });

  test("refuses plain http RPCs except localhost, and unknown chains", () => {
    assert.throws(() =>
      resolveConfig({ ...base, rpcUrls: { solana: "http://rpc.example" } }),
    );
    assert.throws(() => resolveConfig({ ...base, networks: ["ethereum"] }));
    assert.throws(() =>
      resolveConfig({ ...base, rpcUrls: { ethereum: "https://x.example" } }),
    );
  });

  test("warns about chains not in the mode, and needs at least one", () => {
    const cfg = resolveConfig({
      ...base,
      networkMode: "test",
      networks: ["base", "polygon"],
    });
    assert.deepEqual(
      cfg.accepted.map((a) => a.key),
      ["base"],
    );
    assert.match(cfg.warnings.join(), /polygon is not available in test mode/);
    assert.throws(
      () =>
        resolveConfig({ ...base, networkMode: "test", networks: ["plasma"] }),
      /No payment network left/,
    );
  });
});
