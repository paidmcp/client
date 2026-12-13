import { associatedTokenAccount, jsonRpc } from "../chains/balances.js";
import type { AcceptedAsset } from "../chains/chains.js";
import { evmAddressFlag } from "./sanctions.js";

/** USDC (FiatToken): isBlacklisted(address). */
const IS_BLACKLISTED = "0xfe575a87";
/**
 * USDT0 on Plasma: isBlocked(address), the public mapping its blocklist
 * (addToBlockedList / BlockPlaced) writes. It has no isBlacklisted.
 */
const IS_BLOCKED = "0xfbac3951";

/**
 * Whether the token's issuer froze `payTo`, so that a payment to it could
 * never be spent. EVM: the token contract's own blocklist view. Solana: the
 * state of the payee's USDC associated token account, the account x402 pays
 * into; an account that does not exist yet is not frozen. Throws when the
 * RPC cannot answer.
 */
export async function isFrozenPayee(
  asset: AcceptedAsset,
  payTo: string,
  timeoutMs?: number,
): Promise<boolean> {
  if (asset.kind === "evm") {
    return evmAddressFlag(
      asset.rpcUrl,
      asset.asset,
      asset.key === "plasma" ? IS_BLOCKED : IS_BLACKLISTED,
      payTo,
      timeoutMs,
    );
  }
  const account = await associatedTokenAccount(payTo, asset.asset);
  const result = await jsonRpc<{
    value: null | {
      data?: { parsed?: { info?: { mint?: string; state?: string } } };
    };
  }>(
    asset.rpcUrl,
    "getAccountInfo",
    [account, { encoding: "jsonParsed", commitment: "confirmed" }],
    timeoutMs,
  );
  if (result?.value === null) return false;
  const info = result?.value?.data?.parsed?.info;
  if (info?.mint !== asset.asset || typeof info.state !== "string") {
    throw new Error("getAccountInfo: unexpected token account");
  }
  return info.state === "frozen";
}
