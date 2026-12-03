import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { MODE_DEFAULTS, SOLANA_DEVNET } from "../src/chains/chains.js";
import { live, testnet } from "./helpers/fixtures.js";

describe("chains", () => {
  test("live mode pays on Base, Polygon, Arbitrum, Optimism, Plasma and Solana", () => {
    assert.deepEqual(
      live.map((a) => a.key),
      ["base", "polygon", "arbitrum", "optimism", "plasma", "solana"],
    );
  });

  test("test mode pays on testnets only", () => {
    assert.deepEqual(
      testnet.map((a) => a.network),
      [MODE_DEFAULTS.test.baseNetwork, SOLANA_DEVNET],
    );
  });

  test("the token contracts are the ones x402 itself knows", async () => {
    const { DEFAULT_ASSETS: evm } = await import("@x402/evm");
    const { DEFAULT_ASSETS: svm } = await import("@x402/svm");
    for (const asset of [...live, ...testnet].filter(
      (a) => a.key !== "plasma",
    )) {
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
