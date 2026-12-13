import { BalanceCache } from "../chains/balances.js";
import { type Signers, createSigners } from "../chains/keys.js";
import {
  type UserConfig,
  getLedgerPath,
  getPayeeChecksPath,
  getPayeesPath,
  getSellerWalletsPath,
  loadConfig,
} from "../config.js";
import { SpendLedger } from "../payments/ledger.js";
import { PayeeGuard } from "../payments/payee-guard.js";
import { PayeeBook } from "../payments/payees.js";
import { SellerWallets } from "../payments/seller-wallets.js";

// stdout carries the MCP protocol: every log line must go to stderr.
export const log = (message: string) => console.error(`[paidmcp] ${message}`);

export type Wallet = {
  cfg: UserConfig;
  signers: Signers;
  balances: BalanceCache;
  ledger: SpendLedger;
  /** Set when the user turned on confirmPayeeChange. */
  payees?: PayeeBook;
  /** Checks every payment address: sanctions, frozen, the seller's file. */
  guard: PayeeGuard;
};

/** Loads the config, derives the keys and reads the balances once. */
export async function openWallet(): Promise<Wallet> {
  const cfg = loadConfig();
  cfg.warnings.forEach((w) => log(`warning: ${w}`));

  const signers = await createSigners(cfg.seedPhrase, {
    solana: cfg.accepted.some((a) => a.kind === "svm"),
  });
  const balances = new BalanceCache(cfg.accepted, {
    evm: signers.evm.address,
    svm: signers.svm?.address,
  });
  await balances.refresh();
  log(
    `paying from ${signers.evm.address}${signers.svm ? ` (EVM) and ${signers.svm.address} (Solana)` : ""} on ${cfg.accepted.map((a) => a.label).join(", ")}`,
  );
  return {
    cfg,
    signers,
    balances,
    ledger: new SpendLedger(getLedgerPath()),
    payees: cfg.confirmPayeeChange ? new PayeeBook(getPayeesPath()) : undefined,
    guard: new PayeeGuard({
      sellerWallets: new SellerWallets(getSellerWalletsPath()),
      statusCachePath: getPayeeChecksPath(),
      log,
    }),
  };
}
