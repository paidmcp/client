// A seller's own wallet file (/.well-known/x402) can refuse a payment, so
// what is read from it must never refuse a seller's real wallet. The
// fixtures are four files from live servers, anonymized and trimmed, with
// their layout and nesting kept: each embeds payment requirements in its own
// way, one names a wallet without a network, and one has a placeholder
// address in a documentation example.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import {
  BASE_NETWORK_MAINNET,
  POLYGON_NETWORK,
  SOLANA_MAINNET,
} from "../src/chains/chains.js";
import {
  MAX_WALLET_FILE_BYTES,
  SellerWallets,
  sellerPayees,
} from "../src/payments/seller-wallets.js";
import { SOL_PAYEE } from "./helpers/fixtures.js";

const fixture = (name: string) =>
  JSON.parse(
    readFileSync(
      resolve(import.meta.dirname, "fixtures/wallet-files", `${name}.json`),
      "utf8",
    ),
  );

const WALLET = "0x4b0897b0513fdc7c541b6d9d7e929c4e5364d2db";

describe("reading a seller's wallet file", () => {
  test("payment requirements in a list of endpoints, on two chains; the placeholder in an example is ignored", () => {
    assert.deepEqual(sellerPayees(fixture("seller-a")), {
      [BASE_NETWORK_MAINNET]: ["0xefd4f0792073172299cfa9c3a4a47854ec95ba0a"],
      [SOLANA_MAINNET]: [SOL_PAYEE],
    });
  });

  test("payment requirements inside a list of resources", () => {
    assert.deepEqual(sellerPayees(fixture("seller-b")), {
      [BASE_NETWORK_MAINNET]: ["0xf4529243082d99b193cb05b55e07f46399facd10"],
    });
  });

  test("a wallet named without a network gives nothing to compare with", () => {
    assert.deepEqual(sellerPayees(fixture("seller-c")), {});
  });

  test("the same wallet at the top level and in every route", () => {
    assert.deepEqual(sellerPayees(fixture("seller-d")), {
      [BASE_NETWORK_MAINNET]: ["0x3dd71d7e69f7beb391319c6e39e4a04c624f69fb"],
    });
  });

  test("x402 v1 network names count; unknown networks and invalid addresses do not", () => {
    assert.deepEqual(
      sellerPayees({
        accepts: [
          { network: "base", payTo: WALLET.toUpperCase().replace("0X", "0x") },
          { network: "polygon", payTo: WALLET },
          { network: "solana", payTo: SOL_PAYEE },
          { network: "eip155:1", payTo: WALLET },
          { network: "celo", payTo: WALLET },
          { network: "base", payTo: "0x1234" },
          { network: "base", payTo: `0x${"0".repeat(40)}` },
          { network: "solana", payTo: WALLET },
          { network: 8453, payTo: WALLET },
          { network: "base", payTo: { address: WALLET } },
        ],
      }),
      {
        [BASE_NETWORK_MAINNET]: [WALLET],
        [POLYGON_NETWORK]: [WALLET],
        [SOLANA_MAINNET]: [SOL_PAYEE],
      },
    );
  });

  test("placeholders never count as a wallet", () => {
    assert.deepEqual(
      sellerPayees({
        accepts: [
          { network: "base", payTo: `0x${"1".repeat(40)}` },
          { network: "base", payTo: `0x${"f".repeat(40)}` },
          {
            network: "base",
            payTo: "0x000000000000000000000000000000000000dEaD",
          },
          { network: "solana", payTo: "1".repeat(32) },
        ],
      }),
      {},
    );
  });

  test("reads at most eight levels deep and skips example sections", () => {
    let deep: unknown = { network: "base", payTo: WALLET };
    for (let i = 0; i < 9; i += 1) deep = { nested: deep };
    assert.deepEqual(sellerPayees(deep), {});
    let shallow: unknown = { network: "base", payTo: WALLET };
    for (let i = 0; i < 8; i += 1) shallow = { nested: shallow };
    assert.deepEqual(sellerPayees(shallow), {
      [BASE_NETWORK_MAINNET]: [WALLET],
    });
    assert.deepEqual(
      sellerPayees({ examples: [{ network: "base", payTo: WALLET }] }),
      {},
    );
  });

  test("anything that is not an object reads as no wallet", () => {
    for (const value of [null, 42, "text", [], [1, 2]]) {
      assert.deepEqual(sellerPayees(value), {});
    }
  });
});

describe("fetching a seller's wallet file", () => {
  let server: HttpServer;
  let origin = "";
  let dir: string;
  /** What the server answers for /.well-known/x402. */
  let answer: {
    status: number;
    body: string;
    headers?: Record<string, string>;
  };
  let requests: string[] = [];

  before(async () => {
    server = createServer((req, res) => {
      requests.push(req.url ?? "");
      res.statusCode = answer.status;
      for (const [name, value] of Object.entries(answer.headers ?? {})) {
        res.setHeader(name, value);
      }
      res.end(answer.body);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(() => server.close());
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "paidmcp-wallets-"));
    requests = [];
  });

  const file = (payTo: string) =>
    JSON.stringify({ accepts: [{ network: "base", payTo }] });
  const wallets = (now?: () => number) =>
    new SellerWallets(join(dir, "seller-wallets.json"), { now });
  const OTHER = "0x9f8e7d6c5b4a39281706f5e4d3c2b1a098765432";

  test("a payment to a listed wallet is fine; another wallet is named", async () => {
    answer = { status: 200, body: file(WALLET) };
    const w = wallets();
    assert.equal(
      await w.mismatch(origin, BASE_NETWORK_MAINNET, WALLET.toUpperCase()),
      undefined,
    );
    assert.deepEqual(await w.mismatch(origin, BASE_NETWORK_MAINNET, OTHER), [
      WALLET,
    ]);
    assert.deepEqual(requests, ["/.well-known/x402", "/.well-known/x402"]);
  });

  test("a network the file does not name is not limited", async () => {
    answer = { status: 200, body: file(WALLET) };
    assert.equal(
      await wallets().mismatch(origin, POLYGON_NETWORK, OTHER),
      undefined,
    );
  });

  test("missing, not JSON, too large or redirected: nothing to compare with", async () => {
    const cases: Array<typeof answer> = [
      { status: 404, body: "not found" },
      { status: 200, body: "<html>" },
      { status: 200, body: `{"pad":"${"x".repeat(MAX_WALLET_FILE_BYTES)}"}` },
      {
        status: 200,
        body: file(WALLET),
        headers: { "content-length": String(MAX_WALLET_FILE_BYTES + 1) },
      },
      {
        status: 302,
        body: "",
        headers: { location: "https://elsewhere.example/.well-known/x402" },
      },
    ];
    for (const next of cases) {
      answer = next;
      dir = mkdtempSync(join(tmpdir(), "paidmcp-wallets-"));
      assert.equal(
        await wallets().mismatch(origin, BASE_NETWORK_MAINNET, OTHER),
        undefined,
        `${next.status} ${next.body.slice(0, 20)}`,
      );
    }
  });

  test("a server that does not answer gives nothing to compare with", async () => {
    const closed = "http://127.0.0.1:9";
    assert.equal(
      await wallets().mismatch(closed, BASE_NETWORK_MAINNET, OTHER),
      undefined,
    );
  });

  test("the file is read once a day, and again before refusing on a cached copy", async () => {
    let now = 1_000_000;
    const clock = () => now;
    answer = { status: 200, body: file(WALLET) };
    assert.equal(
      await wallets(clock).mismatch(origin, BASE_NETWORK_MAINNET, WALLET),
      undefined,
    );
    assert.equal(
      await wallets(clock).mismatch(origin, BASE_NETWORK_MAINNET, WALLET),
      undefined,
    );
    assert.equal(requests.length, 1);
    // The seller moved to OTHER and updated its file: the cached copy would
    // refuse, so the file is read again first.
    answer = { status: 200, body: file(OTHER) };
    assert.equal(
      await wallets(clock).mismatch(origin, BASE_NETWORK_MAINNET, OTHER),
      undefined,
    );
    assert.equal(requests.length, 2);
    // A day later it is read again.
    now += 24 * 60 * 60_000 + 1;
    await wallets(clock).mismatch(origin, BASE_NETWORK_MAINNET, OTHER);
    assert.equal(requests.length, 3);
  });

  test("a cached copy still counts when the file cannot be read again", async () => {
    answer = { status: 200, body: file(WALLET) };
    const cachePath = join(dir, "seller-wallets.json");
    await new SellerWallets(cachePath).mismatch(
      origin,
      BASE_NETWORK_MAINNET,
      WALLET,
    );
    const offline = new SellerWallets(cachePath, {
      fetch: async () => {
        throw new Error("network down");
      },
    });
    assert.deepEqual(
      await offline.mismatch(origin, BASE_NETWORK_MAINNET, OTHER),
      [WALLET],
    );
  });

  after(() => rmSync(dir, { recursive: true, force: true }));
});
