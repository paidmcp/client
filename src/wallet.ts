import { tokenBalance } from "./balances.js";
import { loadConfig } from "./config.js";
import { createSigners } from "./keys.js";

function formatUnits(value: bigint, decimals = 6): string {
  const base = 10n ** BigInt(decimals);
  const whole = value / base;
  const frac = (value % base)
    .toString()
    .padStart(decimals, "0")
    .replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : `${whole}`;
}

export async function showWallet(): Promise<void> {
  const cfg = loadConfig();
  cfg.warnings.forEach((w) => console.log("Warning:", w));
  console.log("Mode:", cfg.networkMode);

  const signers = await createSigners(cfg.seedPhrase, { solana: true });
  const wallet = { evm: signers.evm.address, svm: signers.svm?.address };
  const chainsOf = (kind: "evm" | "svm") =>
    cfg.accepted
      .filter((a) => a.kind === kind)
      .map((a) => a.label.replace(/^\S+ on /, ""))
      .join(", ") || "not enabled";
  console.log("EVM address:   ", wallet.evm, `(${chainsOf("evm")})`);
  console.log("Solana address:", wallet.svm, `(${chainsOf("svm")})`);

  const balances = await Promise.all(
    cfg.accepted.map((asset) => tokenBalance(asset, wallet).catch(() => null)),
  );
  const width = Math.max(...cfg.accepted.map((a) => a.label.length));
  cfg.accepted.forEach((asset, i) => {
    const balance = balances[i];
    console.log(
      `${asset.label.padEnd(width)}  ${balance === null ? "(unavailable)" : formatUnits(balance)}`,
    );
  });
  console.log(
    "Only the tokens above are used, and each chain is paid from its own balance: send USDC (or USDT0 on Plasma) on one of these chains to the matching address.",
  );
  console.log(
    `Spend caps (USD, across all chains): per call ${cfg.maxPerCallUsdt}, per session ${cfg.maxSessionUsdt}, per day ${cfg.maxDailyUsdt}; ask to confirm at ${cfg.confirmAboveUsdt}+`,
  );
}
