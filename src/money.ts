/** Amounts are in atomic units of 6-decimal stablecoins: 1_000_000 = $1. */
export function toAtomic(usd: number): bigint {
  return BigInt(Math.round(usd * 1_000_000));
}

export function formatUsd(atomic: bigint): string {
  const whole = atomic / 1_000_000n;
  const fraction = (atomic % 1_000_000n)
    .toString()
    .padStart(6, "0")
    .replace(/0+$/, "");
  return `$${fraction ? `${whole}.${fraction}` : whole}`;
}

/** An atomic amount with the given decimals as a plain number string. */
export function formatUnits(value: bigint, decimals = 6): string {
  const base = 10n ** BigInt(decimals);
  const whole = value / base;
  const frac = (value % base)
    .toString()
    .padStart(decimals, "0")
    .replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : `${whole}`;
}
