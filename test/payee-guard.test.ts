// Every payment address is checked before anything is signed: the bundled
// sanctions list, the chain's sanctions oracle, the token issuer's freeze,
// and the seller's own wallet file. A check that cannot run is skipped and
// said so, never a reason to refuse.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  after,
  afterEach,
  before,
  beforeEach,
  describe,
  test,
} from "node:test";
import type { PaymentRequirements } from "@x402/fetch";
import { associatedTokenAccount } from "../src/chains/balances.js";
import {
  type AcceptedAsset,
  BASE_NETWORK_MAINNET,
  PLASMA_NETWORK,
  SOLANA_MAINNET,
  acceptedAssets,
} from "../src/chains/chains.js";
import { PayeeGuard } from "../src/payments/payee-guard.js";
import {
  SANCTIONS_LIST,
  SANCTIONS_ORACLES,
  sanctionedEntry,
} from "../src/payments/sanctions.js";
import { SellerWallets } from "../src/payments/seller-wallets.js";
import { SOL_PAYEE, SOL_USDC } from "./helpers/fixtures.js";

/** On the SDN list (EVM, and Solana). */
const SANCTIONED_EVM = "0x098B716B8Aaf21512996dC57EB0615e2383E2f96";
const SANCTIONED_SOL = "42RLPACwZPx3vYYmxSueqsogfynBDqXK298EDsNoyoHi";
const PAYEE = "0x4b0897b0513fdc7c541b6d9d7e929c4e5364d2db";
const BLACKLISTED = "0x6d1f3c5a7b9e0d2c4f6a8b0e2d4c6f8a0b2d4e6f";

describe("the bundled sanctions list", () => {
  test("has the source, the dates and addresses for EVM and Solana", () => {
    assert.match(
      SANCTIONS_LIST.source,
      /^https:\/\/sanctionslistservice\.ofac\.treas\.gov\//,
    );
    assert.match(SANCTIONS_LIST.published, /^\d{4}-\d{2}-\d{2}$/);
    assert.match(SANCTIONS_LIST.fetched, /^\d{4}-\d{2}-\d{2}$/);
  });

  test("matches EVM addresses in any letter case, on every EVM chain", () => {
    for (const network of [BASE_NETWORK_MAINNET, PLASMA_NETWORK, "eip155:1"]) {
      assert.ok(sanctionedEntry(network, SANCTIONED_EVM.toLowerCase()));
      assert.ok(sanctionedEntry(network, SANCTIONED_EVM));
    }
    assert.equal(sanctionedEntry(BASE_NETWORK_MAINNET, PAYEE), undefined);
  });

  test("matches Solana addresses exactly", () => {
    assert.ok(sanctionedEntry(SOLANA_MAINNET, SANCTIONED_SOL));
    assert.equal(
      sanctionedEntry(SOLANA_MAINNET, SANCTIONED_SOL.toLowerCase()),
      undefined,
    );
    // An EVM entry never matches on Solana, or the other way round.
    assert.equal(sanctionedEntry(SOLANA_MAINNET, SANCTIONED_EVM), undefined);
  });

  test("the oracle is used only where it was found deployed", () => {
    assert.equal(SANCTIONS_ORACLES[PLASMA_NETWORK], undefined);
    assert.equal(SANCTIONS_ORACLES[SOLANA_MAINNET], undefined);
    assert.ok(SANCTIONS_ORACLES[BASE_NETWORK_MAINNET]);
  });
});

describe("checking a payment address", () => {
  let rpc: HttpServer;
  let rpcUrl = "";
  let dir: string;
  let logs: string[];
  const calls: Array<{
    method: string;
    to?: string;
    data?: string;
    account?: string;
  }> = [];
  /** eth_call answers by selector and address; null makes the RPC fail. */
  let flagged: Record<string, string[]> = {};
  let solanaState: string | null = "initialized";
  let rpcDown = false;

  before(async () => {
    rpc = createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      const m = JSON.parse(body);
      const [first] = m.params as [{ to?: string; data?: string } | string];
      calls.push(
        typeof first === "string"
          ? { method: m.method, account: first }
          : { method: m.method, to: first?.to, data: first?.data },
      );
      res.setHeader("content-type", "application/json");
      if (rpcDown) {
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: m.id,
            error: { message: "boom" },
          }),
        );
        return;
      }
      let result: unknown;
      if (m.method === "eth_call") {
        const data = String((first as { data?: string }).data);
        const who = `0x${data.slice(-40)}`;
        const hit = (flagged[data.slice(0, 10)] ?? []).includes(who);
        result = `0x${(hit ? 1n : 0n).toString(16).padStart(64, "0")}`;
      } else {
        result = {
          context: { slot: 1 },
          value:
            solanaState === null
              ? null
              : {
                  data: {
                    parsed: { info: { mint: SOL_USDC, state: solanaState } },
                  },
                },
        };
      }
      res.end(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }));
    });
    await new Promise<void>((r) => rpc.listen(0, "127.0.0.1", r));
    rpcUrl = `http://127.0.0.1:${(rpc.address() as AddressInfo).port}`;
  });
  after(() => rpc.close());
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "paidmcp-guard-"));
    logs = [];
    calls.length = 0;
    flagged = {};
    solanaState = "initialized";
    rpcDown = false;
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const assets = () =>
    acceptedAssets({
      networkMode: "live",
      rpcUrls: { base: rpcUrl, plasma: rpcUrl, solana: rpcUrl },
    });
  const on = (network: string): AcceptedAsset =>
    assets().find((a) => a.network === network)!;
  const requirement = (network: string, payTo: string) =>
    ({
      scheme: "exact",
      network,
      asset: on(network).asset,
      amount: "1000",
      payTo,
      maxTimeoutSeconds: 60,
    }) as PaymentRequirements;
  /** A wallet file that names `payees` (none: no file). */
  const guard = (payees?: string[]) =>
    new PayeeGuard({
      sellerWallets: new SellerWallets(join(dir, "seller-wallets.json"), {
        fetch: async () =>
          payees
            ? new Response(
                JSON.stringify({
                  accepts: payees.map((payTo) => ({
                    network: BASE_NETWORK_MAINNET,
                    payTo,
                  })),
                }),
              )
            : new Response("not found", { status: 404 }),
      }),
      statusCachePath: join(dir, "payee-checks.json"),
      log: (message) => logs.push(message),
    });
  const ctx = { server: "paid.example", origin: "https://paid.example" };
  const check = (
    g: PayeeGuard,
    network: string,
    payTo: string,
    extra: { listedPayTo?: Record<string, string> } = {},
  ) => g.check(requirement(network, payTo), on(network), { ...ctx, ...extra });

  test("an ordinary address passes every check", async () => {
    assert.equal(await check(guard(), BASE_NETWORK_MAINNET, PAYEE), undefined);
    // The USDC blacklist and the oracle were both asked.
    assert.deepEqual(
      calls.map((c) => [c.to, c.data?.slice(0, 10)]).sort(),
      [
        [SANCTIONS_ORACLES[BASE_NETWORK_MAINNET], "0xdf592f7d"],
        [on(BASE_NETWORK_MAINNET).asset, "0xfe575a87"],
      ].sort(),
    );
    assert.deepEqual(logs, []);
  });

  test("an address on the sanctions list is refused without asking the chain", async () => {
    const reason = await check(guard(), BASE_NETWORK_MAINNET, SANCTIONED_EVM);
    assert.match(
      reason ?? "",
      /^0x098B716B8Aaf21512996dC57EB0615e2383E2f96 is on the US Treasury OFAC sanctions list \(SDN entry \d+, list of \d{4}-\d{2}-\d{2}\)/,
    );
    assert.equal(calls.length, 0);
    assert.match(
      (await check(guard(), SOLANA_MAINNET, SANCTIONED_SOL)) ?? "",
      /OFAC sanctions list/,
    );
  });

  test("an address the chain's sanctions oracle lists is refused", async () => {
    flagged["0xdf592f7d"] = [PAYEE];
    assert.equal(
      await check(guard(), BASE_NETWORK_MAINNET, PAYEE),
      `the on-chain sanctions oracle on USDC on Base lists ${PAYEE} as sanctioned`,
    );
  });

  test("an address USDC froze is refused", async () => {
    flagged["0xfe575a87"] = [BLACKLISTED];
    assert.equal(
      await check(guard(), BASE_NETWORK_MAINNET, BLACKLISTED),
      `${BLACKLISTED} is frozen by the issuer of USDC on Base, so a payment to it could never be spent`,
    );
  });

  test("on Plasma the USDT0 blocklist is asked with isBlocked, and there is no oracle", async () => {
    flagged["0xfbac3951"] = [BLACKLISTED];
    assert.match(
      (await check(guard(), PLASMA_NETWORK, BLACKLISTED)) ?? "",
      /is frozen by the issuer of USDT0 on Plasma/,
    );
    assert.deepEqual(
      calls.map((c) => c.data?.slice(0, 10)),
      ["0xfbac3951"],
    );
  });

  test("on Solana a frozen USDC account is refused; a missing one is fine", async () => {
    solanaState = "frozen";
    assert.match(
      (await check(guard(), SOLANA_MAINNET, SOL_PAYEE)) ?? "",
      /is frozen by the issuer of USDC on Solana/,
    );
    // Only the payee's USDC account is read; Solana has no oracle.
    assert.deepEqual(calls, [
      {
        method: "getAccountInfo",
        account: await associatedTokenAccount(SOL_PAYEE, SOL_USDC),
      },
    ]);
    solanaState = null;
    dir = mkdtempSync(join(tmpdir(), "paidmcp-guard-"));
    assert.equal(await check(guard(), SOLANA_MAINNET, SOL_PAYEE), undefined);
  });

  test("when the RPC fails, the checks are skipped and said so", async () => {
    rpcDown = true;
    assert.equal(await check(guard(), BASE_NETWORK_MAINNET, PAYEE), undefined);
    assert.equal(logs.length, 2);
    for (const line of logs) {
      assert.match(
        line,
        new RegExp(
          `^could not run the (frozen-wallet|sanctions oracle) check for ${PAYEE} on USDC on Base \\(eth_call: boom\\); the check was skipped for this payment$`,
        ),
      );
    }
  });

  test("answers are kept for a day, and a failure is not kept", async () => {
    rpcDown = true;
    await check(guard(), BASE_NETWORK_MAINNET, PAYEE);
    rpcDown = false;
    calls.length = 0;
    await check(guard(), BASE_NETWORK_MAINNET, PAYEE);
    assert.equal(calls.length, 2);
    calls.length = 0;
    await check(
      guard(),
      BASE_NETWORK_MAINNET,
      PAYEE.toUpperCase().replace("0X", "0x"),
    );
    assert.equal(calls.length, 0);
  });

  test("an address the seller's own wallet file does not name is refused", async () => {
    const OTHER = "0x9f8e7d6c5b4a39281706f5e4d3c2b1a098765432";
    assert.equal(
      await check(guard([OTHER]), BASE_NETWORK_MAINNET, PAYEE),
      `paid.example asks to be paid at ${PAYEE} on USDC on Base, but its own wallet file (https://paid.example/.well-known/x402) lists only ${OTHER} there`,
    );
    assert.equal(
      await check(guard([OTHER, PAYEE]), BASE_NETWORK_MAINNET, PAYEE),
      undefined,
    );
  });

  test("a listed address for the chain replaces the seller's wallet file", async () => {
    const OTHER = "0x9f8e7d6c5b4a39281706f5e4d3c2b1a098765432";
    assert.equal(
      await check(guard([OTHER]), BASE_NETWORK_MAINNET, PAYEE, {
        listedPayTo: { [BASE_NETWORK_MAINNET]: PAYEE },
      }),
      undefined,
    );
    // A listed address on another chain does not.
    assert.match(
      (await check(guard([OTHER]), BASE_NETWORK_MAINNET, PAYEE, {
        listedPayTo: { [SOLANA_MAINNET]: SOL_PAYEE },
      })) ?? "",
      /its own wallet file/,
    );
  });
});
