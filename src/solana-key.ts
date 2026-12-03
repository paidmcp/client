import { createHmac } from "node:crypto";
import { mnemonicToSeedSync } from "bip39";

const HARDENED = 0x80000000;

/**
 * The Solana private key for a BIP-39 seed phrase, derived with SLIP-0010
 * (ed25519) at m/44'/501'/<account>'/0', the path Phantom, Solflare and
 * Tether WDK use. The same phrase therefore opens the same Solana account in
 * those wallets.
 */
export function deriveSolanaPrivateKey(
  seedPhrase: string,
  account = 0,
): Uint8Array {
  const seed = mnemonicToSeedSync(seedPhrase);
  return slip10Ed25519(seed, [44, 501, account, 0]);
}

/**
 * SLIP-0010 private key derivation for ed25519. ed25519 supports hardened
 * children only, so every index is hardened.
 */
export function slip10Ed25519(seed: Uint8Array, path: number[]): Uint8Array {
  let digest = createHmac("sha512", "ed25519 seed").update(seed).digest();
  for (const index of path) {
    if (!Number.isInteger(index) || index < 0 || index >= HARDENED) {
      throw new Error(`Invalid derivation index: ${index}`);
    }
    const data = Buffer.alloc(37);
    digest.copy(data, 1, 0, 32);
    data.writeUInt32BE(index + HARDENED, 33);
    digest = createHmac("sha512", digest.subarray(32)).update(data).digest();
  }
  return new Uint8Array(digest.subarray(0, 32));
}
