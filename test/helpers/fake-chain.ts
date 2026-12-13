// A fake chain for the e2e test: a JSON-RPC server that answers like Base
// Sepolia and Solana devnet, and the checks a Solana facilitator makes on a
// payment before adding its own signature. Nothing touches a real chain.
import { verify } from "node:crypto";
import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import {
  address,
  getAddressEncoder,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
} from "@solana/kit";
import { SOL_WALLET } from "./fixtures.js";

// Solana devnet, and a facilitator that pays the network fee.
export const SOLANA_DEVNET = "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1";
export const USDC_DEVNET = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
export const SOL_PAY_TO = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
export const SOL_FEE_PAYER = "2wmVCSfPxGPjrnMMn7rchp4uaeoTqN39mXFC2zhPdri9";
export const solanaRequirement = {
  scheme: "exact",
  network: SOLANA_DEVNET,
  asset: USDC_DEVNET,
  amount: "2000",
  payTo: SOL_PAY_TO,
  maxTimeoutSeconds: 60,
  extra: { feePayer: SOL_FEE_PAYER },
};

/**
 * Checks a Solana x402 payment the way a facilitator would before adding its
 * own signature: the client signed the message with its key, the fee payer
 * slot is left for the facilitator, and a TransferChecked moves exactly the
 * price with 6 decimals.
 */
export function isValidSolanaPayment(payment: unknown): boolean {
  const p = payment as {
    accepted?: { network?: string; amount?: string };
    payload?: { transaction?: string };
  };
  if (p?.accepted?.network !== SOLANA_DEVNET) return false;
  if (typeof p.payload?.transaction !== "string") return false;
  const tx = getTransactionDecoder().decode(
    Buffer.from(p.payload.transaction, "base64"),
  );
  const signature = tx.signatures[address(SOL_WALLET)];
  if (!signature || tx.signatures[address(SOL_FEE_PAYER)] !== null) {
    return false;
  }
  const publicKey = Buffer.concat([
    Buffer.from("302a300506032b6570032100", "hex"),
    Buffer.from(getAddressEncoder().encode(address(SOL_WALLET))),
  ]);
  const signedByWallet = verify(
    null,
    Buffer.from(tx.messageBytes),
    { key: publicKey, format: "der", type: "spki" },
    Buffer.from(signature),
  );
  const message = getCompiledTransactionMessageDecoder().decode(
    tx.messageBytes,
  );
  const amount = Buffer.alloc(8);
  amount.writeBigUInt64LE(BigInt(solanaRequirement.amount));
  const transferChecked = Buffer.concat([
    Buffer.from([12]),
    amount,
    Buffer.from([6]),
  ]);
  if (!("instructions" in message)) return false;
  const transfers = message.instructions.filter(
    (ix) => ix.data && Buffer.from(ix.data).equals(transferChecked),
  );
  return (
    signedByWallet &&
    message.staticAccounts[0] === SOL_FEE_PAYER &&
    transfers.length === 1
  );
}

/** An EVM address the fake token contract reports as blacklisted. */
export const FROZEN_EVM_PAYEE = "0x7a3b5C9d1E2f4a6B8c0D2e4F6a8B0c2D4e6F8a0b";

/**
 * eth_call: balanceOf answers a large balance; the blocklist and sanctions
 * views (isBlacklisted, isBlocked, isSanctioned) answer true only for
 * FROZEN_EVM_PAYEE.
 */
function ethCall(params: unknown[]): string {
  const [{ data }] = params as [{ data: string }];
  const word = (value: bigint) => `0x${value.toString(16).padStart(64, "0")}`;
  if (data.startsWith("0x70a08231")) return word(10n ** 12n);
  const frozen = ["0xfe575a87", "0xfbac3951"].includes(data.slice(0, 10));
  const subject = `0x${data.slice(-40)}`;
  return word(frozen && subject === FROZEN_EVM_PAYEE.toLowerCase() ? 1n : 0n);
}

/** Solana getAccountInfo: the USDC mint, or the wallet's token account. */
function solanaAccount(params: unknown[]) {
  const [account, options] = params as [string, { encoding?: string }];
  const context = { slot: 1 };
  if (options?.encoding === "jsonParsed") {
    return {
      context,
      value: {
        executable: false,
        lamports: 2039280,
        owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
        rentEpoch: 0,
        space: 165,
        data: {
          program: "spl-token",
          space: 165,
          parsed: {
            type: "account",
            info: {
              mint: USDC_DEVNET,
              owner: SOL_WALLET,
              state: "initialized",
              tokenAmount: { amount: "5000000", decimals: 6 },
            },
          },
        },
      },
    };
  }
  if (account !== USDC_DEVNET) return { context, value: null };
  // SPL mint layout: decimals at byte 44, isInitialized at byte 45.
  const mint = Buffer.alloc(82);
  mint[44] = 6;
  mint[45] = 1;
  return {
    context,
    value: {
      executable: false,
      lamports: 1461600,
      owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
      rentEpoch: 0,
      space: 82,
      data: [mint.toString("base64"), "base64"],
    },
  };
}

/** Starts the fake RPC on a free local port. */
export async function startFakeRpc(): Promise<{
  server: HttpServer;
  url: string;
}> {
  const server = createServer(async (req, res) => {
    const message = JSON.parse(await readBody(req));
    const answer = (m: {
      id: unknown;
      method: string;
      params?: unknown[];
    }) => ({
      jsonrpc: "2.0",
      id: m.id,
      result:
        m.method === "eth_chainId"
          ? "0x14a34"
          : m.method === "eth_call"
            ? ethCall(m.params ?? [])
            : m.method === "getAccountInfo"
              ? solanaAccount(m.params ?? [])
              : m.method === "getLatestBlockhash"
                ? {
                    context: { slot: 1 },
                    value: {
                      blockhash: "4uQeVj5tqViQh7yWWGStvkEG1Zmhx6uasJtWCJziofM",
                      lastValidBlockHeight: 1000,
                    },
                  }
                : "0x1",
    });
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify(
        Array.isArray(message) ? message.map(answer) : answer(message),
      ),
    );
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  return { server, url: `http://127.0.0.1:${port}` };
}

async function readBody(req: AsyncIterable<unknown>): Promise<string> {
  let body = "";
  for await (const chunk of req) body += chunk;
  return body;
}
