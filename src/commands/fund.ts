import { createSigners } from "../chains/keys.js";
import { type UserConfig, loadConfig } from "../config.js";

/** Circle's public testnet faucet: 20 USDC per address every 2 hours. */
export const TESTNET_FAUCET_URL = "https://faucet.circle.com";

type Addresses = { evm: string; svm?: string };

/**
 * How to put money in the wallet, as lines to print: which address takes
 * which token on which chain, and where free test tokens come from.
 */
export function fundingInstructions(
  cfg: Pick<UserConfig, "networkMode" | "accepted" | "maxDailyUsdt">,
  wallet: Addresses,
): string[] {
  const lines = [`Mode: ${cfg.networkMode}`, "", "Send to:"];
  const width = Math.max(...cfg.accepted.map((a) => a.label.length));
  for (const asset of cfg.accepted) {
    const address = asset.kind === "evm" ? wallet.evm : wallet.svm;
    if (address) lines.push(`  ${asset.label.padEnd(width)}  ${address}`);
  }
  lines.push("");
  if (cfg.networkMode === "test") {
    lines.push(
      "Test mode uses free test USDC, so trying a paid call costs nothing:",
      `  1. Open ${TESTNET_FAUCET_URL}`,
      "  2. Choose USDC and one of the networks above.",
      "  3. Paste the address shown next to that network and send.",
      "The faucet gives 20 USDC per address every 2 hours.",
    );
  } else {
    lines.push(
      "Live mode pays with real money. Send only the token named on each line, on that chain:",
      "a different token, or the right token on another chain, cannot be used for payments.",
      `Your daily cap is $${cfg.maxDailyUsdt}, so a small amount is enough to start.`,
    );
  }
  lines.push(
    "You do not need ETH or SOL: network fees are paid by the server's facilitator.",
    'Check the result with "paidmcp wallet".',
  );
  return lines;
}

export async function showFunding(): Promise<void> {
  const cfg = loadConfig();
  cfg.warnings.forEach((w) => console.log("Warning:", w));
  const signers = await createSigners(cfg.seedPhrase, { solana: true });
  const wallet = { evm: signers.evm.address, svm: signers.svm?.address };
  for (const line of fundingInstructions(cfg, wallet)) console.log(line);
}
