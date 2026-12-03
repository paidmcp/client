import { isAddress } from "@solana/kit";
import type { PaymentRequirements } from "@x402/fetch";

export const BASE_NETWORK_TESTNET = "eip155:84532" as const;
export const BASE_NETWORK_MAINNET = "eip155:8453" as const;
export const PLASMA_NETWORK = "eip155:9745" as const;
export const POLYGON_NETWORK = "eip155:137" as const;
export const ARBITRUM_NETWORK = "eip155:42161" as const;
export const OPTIMISM_NETWORK = "eip155:10" as const;
export const SOLANA_MAINNET =
  "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp" as const;
export const SOLANA_DEVNET = "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1" as const;

export type NetworkMode = "test" | "live";

/** Canonical stablecoin contracts per mode. Payments in anything else are refused. */
export const MODE_DEFAULTS = {
  test: {
    baseNetwork: BASE_NETWORK_TESTNET,
    baseRpcUrl: "https://sepolia.base.org",
    usdcAddress: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
  },
  live: {
    baseNetwork: BASE_NETWORK_MAINNET,
    baseRpcUrl: "https://mainnet.base.org",
    usdcAddress: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  },
} as const;

export const PLASMA_DEFAULTS = {
  rpcUrl: "https://rpc.plasma.to",
  usdt0Address: "0xB8CE59FC3717ada4C02eaDF9682A9e934F625ebb",
} as const;

/** SPL Token program, which owns the USDC mints on Solana. */
export const SPL_TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

/** Longest authorization validity the client will sign, in seconds. */
export const MAX_TIMEOUT_SECONDS = 600;

/** Chains the client pays on, by the name used in the config. */
export const CHAIN_KEYS = [
  "base",
  "polygon",
  "arbitrum",
  "optimism",
  "plasma",
  "solana",
] as const;
export type ChainKey = (typeof CHAIN_KEYS)[number];

/** A CAIP-2 network id, as x402 uses it. */
export type Network = `${string}:${string}`;

/**
 * One (network, token) pair the client pays with. Every token here has 6
 * decimals, so amounts in atomic units compare directly with USD caps.
 */
export type AcceptedAsset = {
  key: ChainKey;
  kind: "evm" | "svm";
  network: Network;
  asset: string;
  label: string;
  rpcUrl: string;
};

type ChainDefinition = Omit<AcceptedAsset, "label"> & {
  token: "USDC" | "USDT0";
  name: string;
};

/**
 * The supported chains per mode. Token contracts match the x402 libraries'
 * own tables (@x402/evm and @x402/svm DEFAULT_ASSETS). Test mode only has
 * testnets; Plasma has no testnet here, so it is live only.
 */
export const CHAINS: Record<NetworkMode, readonly ChainDefinition[]> = {
  test: [
    {
      key: "base",
      kind: "evm",
      name: "Base Sepolia",
      token: "USDC",
      network: BASE_NETWORK_TESTNET,
      asset: MODE_DEFAULTS.test.usdcAddress,
      rpcUrl: MODE_DEFAULTS.test.baseRpcUrl,
    },
    {
      key: "solana",
      kind: "svm",
      name: "Solana devnet",
      token: "USDC",
      network: SOLANA_DEVNET,
      asset: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
      rpcUrl: "https://api.devnet.solana.com",
    },
  ],
  live: [
    {
      key: "base",
      kind: "evm",
      name: "Base",
      token: "USDC",
      network: BASE_NETWORK_MAINNET,
      asset: MODE_DEFAULTS.live.usdcAddress,
      rpcUrl: MODE_DEFAULTS.live.baseRpcUrl,
    },
    {
      key: "polygon",
      kind: "evm",
      name: "Polygon",
      token: "USDC",
      network: POLYGON_NETWORK,
      asset: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359",
      rpcUrl: "https://polygon-bor-rpc.publicnode.com",
    },
    {
      key: "arbitrum",
      kind: "evm",
      name: "Arbitrum",
      token: "USDC",
      network: ARBITRUM_NETWORK,
      asset: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
      rpcUrl: "https://arb1.arbitrum.io/rpc",
    },
    {
      key: "optimism",
      kind: "evm",
      name: "Optimism",
      token: "USDC",
      network: OPTIMISM_NETWORK,
      asset: "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85",
      rpcUrl: "https://mainnet.optimism.io",
    },
    {
      key: "plasma",
      kind: "evm",
      name: "Plasma",
      token: "USDT0",
      network: PLASMA_NETWORK,
      asset: PLASMA_DEFAULTS.usdt0Address,
      rpcUrl: PLASMA_DEFAULTS.rpcUrl,
    },
    {
      key: "solana",
      kind: "svm",
      name: "Solana",
      token: "USDC",
      network: SOLANA_MAINNET,
      asset: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      rpcUrl: "https://api.mainnet-beta.solana.com",
    },
  ],
};

/**
 * The only (network, token) pairs the client pays with, in order of
 * preference: when two options cost the same, the earlier one is used.
 * `networks` limits the chains; RPC URLs and the Base USDC / Plasma USDT0
 * contracts can be overridden.
 */
export function acceptedAssets(opts: {
  networkMode: NetworkMode;
  usdcAddress?: string;
  usdt0Address?: string;
  networks?: readonly ChainKey[];
  rpcUrls?: Partial<Record<ChainKey, string>>;
}): AcceptedAsset[] {
  return CHAINS[opts.networkMode]
    .filter((c) => !opts.networks || opts.networks.includes(c.key))
    .map(({ token, name, ...chain }) => ({
      ...chain,
      asset:
        (chain.key === "base" && opts.usdcAddress) ||
        (chain.key === "plasma" && opts.usdt0Address) ||
        chain.asset,
      rpcUrl: opts.rpcUrls?.[chain.key] ?? chain.rpcUrl,
      label: `${token} on ${name}`,
    }));
}

export function findAcceptedAsset(
  requirement: PaymentRequirements,
  accepted: readonly AcceptedAsset[],
): AcceptedAsset | undefined {
  const asset = String(requirement.asset);
  return accepted.find(
    (a) =>
      a.network === requirement.network &&
      // EVM addresses are hex, so case does not matter; Solana addresses are
      // base58, where a different case is a different account.
      (a.kind === "evm"
        ? a.asset.toLowerCase() === asset.toLowerCase()
        : a.asset === asset),
  );
}

const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const EVM_ZERO_ADDRESS = /^0x0{40}$/;

/**
 * Why the client will not sign this payment option, or undefined when it
 * may: the "exact" scheme with its plain authorization flow, an accepted
 * network + token, a positive whole amount, a valid payee for the chain and
 * a bounded validity window. On Solana the fee payer must be someone else
 * (the facilitator), so the user's wallet never pays or signs as fee payer.
 */
export function refusalReason(
  requirement: PaymentRequirements,
  opts: {
    accepted: readonly AcceptedAsset[];
    ownAddresses?: readonly string[];
  },
): string | undefined {
  if (requirement.scheme !== "exact") return "unsupported scheme";
  const flow = requirement.extra?.paymentFlow;
  if (flow != null && flow !== "authorization") {
    return "unsupported payment flow";
  }
  const asset = findAcceptedAsset(requirement, opts.accepted);
  if (!asset) return "unsupported token or network";
  if (!/^[0-9]+$/.test(String(requirement.amount))) return "invalid amount";
  if (BigInt(requirement.amount) <= 0n) return "invalid amount";
  const timeout = Number(requirement.maxTimeoutSeconds ?? 0);
  if (!Number.isFinite(timeout) || timeout > MAX_TIMEOUT_SECONDS) {
    return "validity window too long";
  }
  const payTo = String(requirement.payTo);
  if (asset.kind === "evm") {
    if (!EVM_ADDRESS.test(payTo) || EVM_ZERO_ADDRESS.test(payTo)) {
      return "invalid payee";
    }
    return undefined;
  }
  if (!isAddress(payTo)) return "invalid payee";
  const feePayer = requirement.extra?.feePayer;
  if (typeof feePayer !== "string" || !isAddress(feePayer)) {
    return "missing or invalid fee payer";
  }
  if (opts.ownAddresses?.includes(feePayer)) {
    return "the fee payer is this wallet";
  }
  return undefined;
}

/**
 * Picks the cheapest payment option the client is willing to sign (see
 * refusalReason) within the per-call cap and the wallet balance. Ties go to
 * the earlier accepted chain. Throws with a readable reason when nothing
 * qualifies.
 */
export function selectRequirement(
  requirements: PaymentRequirements[],
  opts: {
    accepted: readonly AcceptedAsset[];
    maxPerCallAtomic: bigint;
    balances: ReadonlyMap<string, bigint>;
    ownAddresses?: readonly string[];
  },
): PaymentRequirements {
  const candidates = requirements.filter(
    (r) => refusalReason(r, opts) === undefined,
  );
  if (candidates.length === 0) {
    // Options in a token the client pays with, refused for another reason.
    const refused = requirements
      .filter((r) => findAcceptedAsset(r, opts.accepted))
      .map(
        (r) =>
          `${findAcceptedAsset(r, opts.accepted)?.label}: ${refusalReason(r, opts)}`,
      );
    if (refused.length > 0) {
      throw new Error(
        `The server's payment request was refused (${[...new Set(refused)].join("; ")}). No payment was made.`,
      );
    }
    const offered = requirements
      .map((r) => `${r.scheme}/${r.network}/${String(r.asset)}`)
      .join(", ");
    throw new Error(
      `The server asked for payment in a token or network this client does not pay with (${offered || "none"}). Accepted: ${opts.accepted.map((a) => a.label).join(", ")}.`,
    );
  }
  const withinCap = candidates.filter(
    (r) => BigInt(r.amount) <= opts.maxPerCallAtomic,
  );
  if (withinCap.length === 0) {
    throw new Error(
      `The price is above your per-call cap (maxPerCallUsdt). Cheapest option: ${formatUsd(minAmount(candidates))}.`,
    );
  }
  const rank = (r: PaymentRequirements) =>
    opts.accepted.findIndex((a) => a.network === r.network);
  const affordable = withinCap
    .filter((r) => {
      const balance = opts.balances.get(r.network);
      return balance !== undefined && balance >= BigInt(r.amount);
    })
    .sort((a, b) => {
      const diff = BigInt(a.amount) - BigInt(b.amount);
      return diff !== 0n ? (diff < 0n ? -1 : 1) : rank(a) - rank(b);
    });
  if (affordable.length === 0) {
    const where = [...new Set(withinCap.map((r) => r.network))]
      .map((n) => opts.accepted.find((a) => a.network === n)?.label ?? n)
      .join(" or ");
    throw new Error(
      `Insufficient balance for ${formatUsd(minAmount(withinCap))} in ${where}. Fund your wallet (see "paidmcp wallet").`,
    );
  }
  return affordable[0];
}

function minAmount(requirements: PaymentRequirements[]): bigint {
  return requirements
    .map((r) => BigInt(r.amount))
    .reduce((a, b) => (a < b ? a : b));
}

/**
 * Normalizes a paid MCP endpoint to its base URL. Requires https, except for
 * local development hosts, so a network attacker cannot rewrite the payee.
 * A trailing "/mcp" is removed because the client appends it.
 */
export function normalizeEndpoint(endpoint: string): string {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new Error(`Invalid endpoint URL: ${endpoint}`);
  }
  if (url.protocol === "http:" && !isLocalHost(url.hostname)) {
    throw new Error(
      `Refusing plain http endpoint ${endpoint}: payment details could be altered in transit. Use https.`,
    );
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error(`Unsupported endpoint protocol: ${url.protocol}`);
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error(
      "Endpoint must not contain credentials, a query or a fragment.",
    );
  }
  return `${url.origin}${url.pathname}`
    .replace(/\/+$/, "")
    .replace(/\/mcp$/, "");
}

export function isLocalHost(hostname: string): boolean {
  return ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
}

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

/**
 * Settings for x402's built-in spend controls. They default to $1 per payment
 * and to the tokens x402 knows (USDC, not Plasma USDT0), which would block
 * payments the user allowed and silently refuse every USDT0 payment. Align
 * them with this client's policy: the cap is maxPerCallUsdt, and every
 * accepted token is allowed with that cap.
 */
export function x402SpendControls(cfg: {
  maxPerCallUsdt: number;
  accepted: readonly AcceptedAsset[];
}) {
  const cap = toAtomic(cfg.maxPerCallUsdt).toString();
  return {
    maxAmountPerPayment: `$${cfg.maxPerCallUsdt}`,
    allowedAssets: cfg.accepted.map((a) => ({
      network: a.network,
      asset: a.asset,
      maxAmountPerPayment: cap,
    })),
  };
}
