// Shared test data: the well-known "abandon ... about" test phrase, its
// Solana account, and the live-mode chains.
import { acceptedAssets } from "../../src/chains/chains.js";

export const SEED =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
export const SOL_WALLET = "HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk";
export const SOL_USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const FEE_PAYER = "2wmVCSfPxGPjrnMMn7rchp4uaeoTqN39mXFC2zhPdri9";
export const SOL_PAYEE = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
export const EVM_PAYEE = "0x2222222222222222222222222222222222222222";

export const live = acceptedAssets({ networkMode: "live" });
export const testnet = acceptedAssets({ networkMode: "test" });
export const usdcOn = (network: string) =>
  live.find((a) => a.network === network)!.asset;
