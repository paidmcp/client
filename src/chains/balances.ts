import {
  address,
  getAddressEncoder,
  getProgramDerivedAddress,
} from "@solana/kit";
import { type AcceptedAsset, SPL_TOKEN_PROGRAM } from "./chains.js";

const ASSOCIATED_TOKEN_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
const RPC_TIMEOUT_MS = 8_000;

/** The wallet's address on each kind of chain. */
export type WalletAddresses = { evm: string; svm?: string };

/** One JSON-RPC call to a chain's RPC; throws on any error. */
export async function jsonRpc<T>(
  url: string,
  method: string,
  params: unknown[],
  timeoutMs = RPC_TIMEOUT_MS,
): Promise<T> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`${method}: HTTP ${response.status}`);
  const body = (await response.json()) as {
    result?: T;
    error?: { message?: string };
  };
  if (body.error) throw new Error(`${method}: ${body.error.message}`);
  return body.result as T;
}

/** ERC-20 balanceOf(owner), read with one eth_call. */
export async function evmTokenBalance(
  rpcUrl: string,
  token: string,
  owner: string,
): Promise<bigint> {
  if (!/^0x[0-9a-fA-F]{40}$/.test(owner)) throw new Error("Invalid owner");
  const data = `0x70a08231${owner.slice(2).toLowerCase().padStart(64, "0")}`;
  const result = await jsonRpc<string>(rpcUrl, "eth_call", [
    { to: token, data },
    "latest",
  ]);
  if (!/^0x[0-9a-fA-F]{1,64}$/.test(result)) {
    throw new Error("eth_call: unexpected balanceOf result");
  }
  return BigInt(result);
}

/** The associated token account x402 pays from on Solana. */
export async function associatedTokenAccount(
  owner: string,
  mint: string,
): Promise<string> {
  const encoder = getAddressEncoder();
  const [ata] = await getProgramDerivedAddress({
    programAddress: address(ASSOCIATED_TOKEN_PROGRAM),
    seeds: [
      encoder.encode(address(owner)),
      encoder.encode(address(SPL_TOKEN_PROGRAM)),
      encoder.encode(address(mint)),
    ],
  });
  return ata;
}

/**
 * The balance of the owner's associated token account for a mint. x402
 * pays from that account only, so other token accounts are not counted. An
 * account that does not exist yet, or that now belongs to someone else,
 * holds 0 for this wallet.
 */
export async function solanaTokenBalance(
  rpcUrl: string,
  mint: string,
  owner: string,
): Promise<bigint> {
  const ata = await associatedTokenAccount(owner, mint);
  const result = await jsonRpc<{
    value: null | {
      data?: {
        parsed?: {
          info?: {
            mint?: string;
            owner?: string;
            tokenAmount?: { amount?: string };
          };
        };
      };
    };
  }>(rpcUrl, "getAccountInfo", [
    ata,
    { encoding: "jsonParsed", commitment: "confirmed" },
  ]);
  if (result.value === null) return 0n;
  const info = result.value.data?.parsed?.info;
  const amount = info?.tokenAmount?.amount;
  if (info?.mint !== mint || !/^[0-9]+$/.test(amount ?? "")) {
    throw new Error("getAccountInfo: unexpected token account");
  }
  // SPL Token lets an account's owner be reassigned; this wallet can no
  // longer spend from it.
  if (info.owner !== owner) return 0n;
  return BigInt(amount as string);
}

export function tokenBalance(
  asset: AcceptedAsset,
  wallet: WalletAddresses,
): Promise<bigint> {
  if (asset.kind === "evm") {
    return evmTokenBalance(asset.rpcUrl, asset.asset, wallet.evm);
  }
  if (!wallet.svm) return Promise.reject(new Error("No Solana address"));
  return solanaTokenBalance(asset.rpcUrl, asset.asset, wallet.svm);
}

/**
 * Balances per network, fetched in parallel and reused for `ttlMs`, so a
 * burst of tool calls does not query every chain each time. A chain whose
 * RPC fails keeps its last known balance (or none, which means it is not
 * used to pay). After a payment is signed, `spend` lowers the cached balance
 * right away.
 */
export class BalanceCache {
  readonly balances = new Map<string, bigint>();
  private fetchedAt = 0;
  private pending: Promise<void> | undefined;

  constructor(
    private readonly assets: readonly AcceptedAsset[],
    private readonly wallet: WalletAddresses,
    private readonly ttlMs = 15_000,
    private readonly now: () => number = Date.now,
  ) {}

  /** Refreshes when the cache is older than ttlMs (or always with force). */
  refresh(force = false): Promise<void> {
    if (this.pending) return this.pending;
    if (!force && this.now() - this.fetchedAt < this.ttlMs) {
      return Promise.resolve();
    }
    this.pending = Promise.all(
      this.assets.map(async (asset) => {
        try {
          this.balances.set(
            asset.network,
            await tokenBalance(asset, this.wallet),
          );
        } catch {
          // keep the last known value
        }
      }),
    ).then(() => {
      this.fetchedAt = this.now();
      this.pending = undefined;
    });
    return this.pending;
  }

  spend(network: string, amount: bigint): void {
    const balance = this.balances.get(network);
    if (balance === undefined) return;
    this.balances.set(network, balance > amount ? balance - amount : 0n);
  }
}
