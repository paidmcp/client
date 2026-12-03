import assert from "node:assert/strict";
import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import {
  BalanceCache,
  associatedTokenAccount,
  evmTokenBalance,
  solanaTokenBalance,
} from "../src/chains/balances.js";
import {
  BASE_NETWORK_MAINNET,
  POLYGON_NETWORK,
  acceptedAssets,
} from "../src/chains/chains.js";
import { SOL_PAYEE, SOL_USDC, SOL_WALLET, usdcOn } from "./helpers/fixtures.js";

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
