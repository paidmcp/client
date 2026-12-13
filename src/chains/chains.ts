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

/** Every network the client can pay on, in either mode. */
const KNOWN_NETWORKS: ReadonlySet<string> = new Set(
  [...CHAINS.test, ...CHAINS.live].map((chain) => chain.network),
);

/**
 * x402 v1 network names, and spellings sellers use for them, of the
 * networks this client pays on.
 */
const NETWORK_NAMES: Record<string, Network> = {
  base: BASE_NETWORK_MAINNET,
  "base-mainnet": BASE_NETWORK_MAINNET,
  "base-sepolia": BASE_NETWORK_TESTNET,
  polygon: POLYGON_NETWORK,
  "polygon-mainnet": POLYGON_NETWORK,
  arbitrum: ARBITRUM_NETWORK,
  "arbitrum-one": ARBITRUM_NETWORK,
  optimism: OPTIMISM_NETWORK,
  plasma: PLASMA_NETWORK,
  solana: SOLANA_MAINNET,
  "solana-mainnet": SOLANA_MAINNET,
  "solana-devnet": SOLANA_DEVNET,
};

/**
 * The CAIP-2 id of a network this client pays on, from its CAIP-2 id or its
 * x402 v1 name. Undefined for any other network.
 */
export function knownNetwork(name: string): Network | undefined {
  if (KNOWN_NETWORKS.has(name)) return name as Network;
  return Object.hasOwn(NETWORK_NAMES, name.toLowerCase())
    ? NETWORK_NAMES[name.toLowerCase()]
    : undefined;
}

/**
 * The mainnet network of a chain as directory.json names it ("base",
 * "solana", ...). Undefined for a chain this client does not pay on.
 */
export function listedChainNetwork(chain: string): Network | undefined {
  return CHAINS.live.find((c) => c.key === chain)?.network;
}

const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const EVM_ZERO_ADDRESS = /^0x0{40}$/;

/** Whether `address` can receive a payment on `network`. */
export function isPayeeAddress(network: string, address: string): boolean {
  if (network.startsWith("eip155:")) {
    return EVM_ADDRESS.test(address) && !EVM_ZERO_ADDRESS.test(address);
  }
  return network.startsWith("solana:") && isAddress(address);
}

/**
 * Whether two addresses on `network` are the same account: EVM addresses
 * are hex, so case does not matter; Solana addresses are base58, where a
 * different case is a different account.
 */
export function sameAddress(network: string, a: string, b: string): boolean {
  return network.startsWith("eip155:")
    ? a.toLowerCase() === b.toLowerCase()
    : a === b;
}
