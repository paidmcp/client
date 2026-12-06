import { type UserConfig, getLedgerPath, loadConfig } from "../config.js";
import { formatUsd, toAtomic } from "../money.js";
import { SpendLedger } from "../payments/ledger.js";

/**
 * What the wallet has spent, as lines to print: today's total against the
 * daily cap, then each recorded day, newest first.
 */
export function spendReport(
  cfg: Pick<UserConfig, "maxDailyUsdt">,
  history: ReadonlyArray<{ day: string; amount: bigint }>,
  now = new Date(),
): string[] {
  const today = now.toISOString().slice(0, 10);
  const cap = toAtomic(cfg.maxDailyUsdt);
  const spent = history.find((entry) => entry.day === today)?.amount ?? 0n;
  const left = cap > spent ? cap - spent : 0n;
  const lines = [
    `Today (${today}, UTC): ${formatUsd(spent)} of the ${formatUsd(cap)} daily cap, ${formatUsd(left)} left`,
  ];
  const days = history.filter((entry) => entry.amount > 0n);
  if (days.length === 0) {
    lines.push("No payments recorded yet.");
    return lines;
  }
  lines.push("By day (UTC), newest first:");
  for (const entry of days) {
    lines.push(`  ${entry.day}  ${formatUsd(entry.amount)}`);
  }
  lines.push(
    "Totals cover every paidmcp proxy on this machine and every chain. An amount counts once its payment is signed, even if the server never collects it.",
  );
  return lines;
}

export function showSpend(): void {
  const cfg = loadConfig();
  const history = new SpendLedger(getLedgerPath()).history();
  for (const line of spendReport(cfg, history)) console.log(line);
}
