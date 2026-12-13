import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import {
  type AcceptedAsset,
  CHAIN_KEYS,
  CHAINS,
  type ChainKey,
  MODE_DEFAULTS,
  acceptedAssets,
} from "./chains/chains.js";
import { isLocalHost } from "./endpoint.js";

const evmAddress = z.string().regex(/^0x[a-fA-F0-9]{40}$/);

/** RPC URLs see your addresses and balances: https only, except locally. */
const rpcUrl = z
  .string()
  .url()
  .refine(
    isSecureRpcUrl,
    "RPC URLs must use https (plain http is allowed for localhost only)",
  );

function isSecureRpcUrl(value: string): boolean {
  const url = new URL(value);
  return (
    url.protocol === "https:" ||
    (url.protocol === "http:" && isLocalHost(url.hostname))
  );
}

const UserConfigSchema = z.object({
  seedPhrase: z.string().min(20),
  networkMode: z.enum(["test", "live"]).default("test"),
  // Chains to pay on; omitted means every chain available in networkMode.
  networks: z.array(z.enum(CHAIN_KEYS)).min(1).optional(),
  // Optional overrides; omitted values use the defaults for networkMode.
  rpcUrls: z.partialRecord(z.enum(CHAIN_KEYS), rpcUrl).optional(),
  // Older settings: plain http still works here (with a warning) so existing
  // configs keep loading.
  baseRpcUrl: z.string().url().optional(),
  plasmaRpcUrl: z.string().url().optional(),
  usdcAddress: evmAddress.optional(),
  usdt0Address: evmAddress.optional(),
  maxPerCallUsdt: z.number().positive().default(0.25),
  maxSessionUsdt: z.number().positive().default(5),
  maxDailyUsdt: z.number().positive().default(10),
  confirmAboveUsdt: z.number().nonnegative().default(0.05),
  // Off unless set: a cap on what one server can be paid per UTC day.
  maxPerServerDailyUsdt: z.number().positive().optional(),
  // Off unless set: ask before paying a server at an address it has not
  // been paid at before.
  confirmPayeeChange: z.boolean().default(false),
});

export type UserConfig = Pick<
  z.infer<typeof UserConfigSchema>,
  | "seedPhrase"
  | "networkMode"
  | "maxPerCallUsdt"
  | "maxSessionUsdt"
  | "maxDailyUsdt"
  | "confirmAboveUsdt"
  | "maxPerServerDailyUsdt"
  | "confirmPayeeChange"
> & {
  /** The chains and tokens payments may use, in order of preference. */
  accepted: AcceptedAsset[];
  warnings: string[];
};

export function getConfigDir(): string {
  return join(homedir(), ".paidmcp");
}

export function getConfigPath(): string {
  return join(getConfigDir(), "config.json");
}

export function getLedgerPath(): string {
  return join(getConfigDir(), "spend-ledger.json");
}

export function getPayeesPath(): string {
  return join(getConfigDir(), "payees.json");
}

/** What sellers' /.well-known/x402 files said, kept for a day. */
export function getSellerWalletsPath(): string {
  return join(getConfigDir(), "seller-wallets.json");
}

/** On-chain answers about payment addresses (frozen, sanctioned), for a day. */
export function getPayeeChecksPath(): string {
  return join(getConfigDir(), "payee-checks.json");
}

export function loadConfig(): UserConfig {
  const path = getConfigPath();
  if (!existsSync(path)) {
    throw new Error(
      `Missing config file at ${path}. Run "paidmcp init" first.`,
    );
  }
  return resolveConfig(JSON.parse(readFileSync(path, "utf-8")));
}

export function resolveConfig(raw: unknown): UserConfig {
  const parsed = UserConfigSchema.parse(raw);
  const mode = MODE_DEFAULTS[parsed.networkMode];
  const otherMode =
    MODE_DEFAULTS[parsed.networkMode === "test" ? "live" : "test"];
  const warnings: string[] = [];
  // Older versions wrote the test-mode defaults into the config, so treat
  // the other mode's default as "unset" when the mode is switched.
  const usdcAddress =
    parsed.usdcAddress &&
    parsed.usdcAddress.toLowerCase() !== otherMode.usdcAddress.toLowerCase()
      ? parsed.usdcAddress
      : mode.usdcAddress;
  if (usdcAddress.toLowerCase() !== mode.usdcAddress.toLowerCase()) {
    warnings.push(
      `usdcAddress ${usdcAddress} is not the ${parsed.networkMode === "test" ? "Base Sepolia" : "Base mainnet"} USDC contract (${mode.usdcAddress}). Payments in USDC on Base will be refused; remove usdcAddress from the config to use the default.`,
    );
  }
  const baseRpcUrl =
    parsed.baseRpcUrl && parsed.baseRpcUrl !== otherMode.baseRpcUrl
      ? parsed.baseRpcUrl
      : undefined;
  for (const [name, value] of [
    ["baseRpcUrl", parsed.baseRpcUrl],
    ["plasmaRpcUrl", parsed.plasmaRpcUrl],
  ] as const) {
    if (value && !isSecureRpcUrl(value)) {
      warnings.push(
        `${name} ${value} uses plain http: anyone on the network can read your address and balances. Use https.`,
      );
    }
  }
  const rpcUrls: Partial<Record<ChainKey, string>> = {
    ...(baseRpcUrl ? { base: baseRpcUrl } : {}),
    ...(parsed.plasmaRpcUrl ? { plasma: parsed.plasmaRpcUrl } : {}),
    ...parsed.rpcUrls,
  };

  const available = CHAINS[parsed.networkMode].map((c) => c.key);
  const unavailable = (parsed.networks ?? []).filter(
    (key) => !available.includes(key),
  );
  if (unavailable.length > 0) {
    warnings.push(
      `networks: ${unavailable.join(", ")} ${unavailable.length === 1 ? "is" : "are"} not available in ${parsed.networkMode} mode (available: ${available.join(", ")}).`,
    );
  }
  const accepted = acceptedAssets({
    networkMode: parsed.networkMode,
    usdcAddress,
    usdt0Address: parsed.usdt0Address,
    networks: parsed.networks,
    rpcUrls,
  });
  if (accepted.length === 0) {
    throw new Error(
      `No payment network left: "networks" in ${getConfigPath()} lists none of the ${parsed.networkMode} mode chains (${available.join(", ")}).`,
    );
  }
  return {
    seedPhrase: parsed.seedPhrase,
    networkMode: parsed.networkMode,
    maxPerCallUsdt: parsed.maxPerCallUsdt,
    maxSessionUsdt: parsed.maxSessionUsdt,
    maxDailyUsdt: parsed.maxDailyUsdt,
    confirmAboveUsdt: parsed.confirmAboveUsdt,
    maxPerServerDailyUsdt: parsed.maxPerServerDailyUsdt,
    confirmPayeeChange: parsed.confirmPayeeChange,
    accepted,
    warnings,
  };
}
