import { createKeyPairSignerFromPrivateKeyBytes } from "@solana/kit";
import WalletManagerEvm from "@tetherto/wdk-wallet-evm";
import type { ClientEvmSigner } from "@x402/evm";
import type { ClientSvmSigner } from "@x402/svm";
import { MODE_DEFAULTS } from "./policy.js";
import { deriveSolanaPrivateKey } from "./solana-key.js";

export type Signers = {
  evm: ClientEvmSigner;
  /** Absent when no Solana chain is enabled. */
  svm?: ClientSvmSigner;
};

/**
 * The wallet's signers for one seed phrase: the EVM account at
 * m/44'/60'/0'/0/0 (one address on every EVM chain; the chain id is part of
 * each signed authorization) and the Solana account at m/44'/501'/0'/0'.
 * The Solana key cannot be exported from the signer.
 */
export async function createSigners(
  seedPhrase: string,
  opts: { solana: boolean },
): Promise<Signers> {
  // The RPC is not used for signing typed data.
  const account = await new WalletManagerEvm(seedPhrase, {
    provider: MODE_DEFAULTS.live.baseRpcUrl,
  }).getAccount();
  const evm: ClientEvmSigner = {
    address: account.address as `0x${string}`,
    signTypedData: (message) =>
      account.signTypedData(
        message as Parameters<typeof account.signTypedData>[0],
      ) as Promise<`0x${string}`>,
  };
  if (!opts.solana) return { evm };
  const privateKey = deriveSolanaPrivateKey(seedPhrase);
  try {
    return {
      evm,
      svm: await createKeyPairSignerFromPrivateKeyBytes(privateKey),
    };
  } finally {
    privateKey.fill(0);
  }
}
