import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createKeyPairSignerFromPrivateKeyBytes } from "@solana/kit";
import {
  deriveSolanaPrivateKey,
  slip10Ed25519,
} from "../src/chains/solana-key.js";
import { SEED, SOL_WALLET } from "./helpers/fixtures.js";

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
