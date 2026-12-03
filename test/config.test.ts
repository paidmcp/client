import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { resolveConfig } from "../src/config.js";
import { SEED } from "./helpers/fixtures.js";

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

  test("older http baseRpcUrl/plasmaRpcUrl still load, with a warning", () => {
    const cfg = resolveConfig({
      ...base,
      baseRpcUrl: "http://node.lan:8545",
    });
    assert.equal(cfg.accepted[0].rpcUrl, "http://node.lan:8545");
    assert.match(cfg.warnings.join(), /baseRpcUrl .* uses plain http/);
  });

  test("refuses plain http in rpcUrls except localhost, and unknown chains", () => {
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
