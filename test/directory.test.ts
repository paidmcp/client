// Directory mode decides which servers can be paid and at what price, so
// what it reads from directory.json is checked before it is used.
import assert from "node:assert/strict";
import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import { connectSnippet } from "../src/commands/connect.js";
import {
  DirectorySource,
  type Listing,
  capOutcome,
  checkDirectoryUrl,
  listedPayeeRefusal,
  listedPriceRefusal,
  listingAt,
  parseDirectory,
  payableChains,
  searchTools,
} from "../src/directory/listings.js";
import {
  BASE_NETWORK_MAINNET,
  POLYGON_NETWORK,
  SOLANA_MAINNET,
} from "../src/chains/chains.js";
import { SingleServerChecks } from "../src/directory/listed-server.js";
import type { PayeeGuard } from "../src/payments/payee-guard.js";
import { EVM_PAYEE, SOL_PAYEE } from "./helpers/fixtures.js";
import type { PaymentRequirements } from "@x402/fetch";

const entry = (over: Record<string, unknown> = {}) => ({
  id: "prices",
  name: "Crypto Prices",
  tagline: "Market data for agents",
  description: "Current prices and market stats.",
  endpoint: "https://prices.example/mcp",
  listingType: "live",
  chains: ["base", "solana"],
  tags: ["crypto", "data"],
  tools: [
    {
      name: "get_price",
      description: "Spot price of a token",
      priceUsdt: 0.01,
    },
    { name: "get_history", description: "Daily candles", priceUsdt: 0.05 },
  ],
  ...over,
});

describe("reading directory.json", () => {
  test("keeps valid listings and normalizes the endpoint", () => {
    const [listing] = parseDirectory({ mcps: [entry()] });
    assert.equal(listing.baseUrl, "https://prices.example");
    assert.equal(listing.tools.length, 2);
  });

  test("drops entries it must not connect to, and keeps the rest", () => {
    const listings = parseDirectory({
      mcps: [
        entry({ id: "http", endpoint: "http://prices.example" }),
        entry({ id: "creds", endpoint: "https://user:pw@prices.example" }),
        entry({ id: "no-tools", tools: [] }),
        entry({ id: "negative", tools: [{ name: "t", priceUsdt: -1 }] }),
        "not an object",
        entry({ id: "good" }),
        // A second entry with a taken id could shadow the first.
        entry({ id: "good", endpoint: "https://other.example" }),
      ],
    });
    assert.deepEqual(
      listings.map((listing) => [listing.id, listing.baseUrl]),
      [["good", "https://prices.example"]],
    );
  });

  test("rejects a file that is not a directory", () => {
    assert.throws(() => parseDirectory({ servers: [] }));
    assert.throws(() => parseDirectory("<html>"));
  });

  test("reads only https directories, except on localhost", () => {
    assert.equal(
      checkDirectoryUrl("https://paidmcp.dev/directory.json"),
      "https://paidmcp.dev/directory.json",
    );
    assert.ok(checkDirectoryUrl("http://127.0.0.1:3000/directory.json"));
    assert.throws(
      () => checkDirectoryUrl("http://paidmcp.dev/directory.json"),
      /must use https/,
    );
    assert.throws(
      () => checkDirectoryUrl("https://u:p@paidmcp.dev/directory.json"),
      /no credentials/,
    );
    assert.throws(() => checkDirectoryUrl("directory.json"), /Invalid/);
  });
});

describe("the directory source", () => {
  let http: HttpServer;
  let url = "";
  let requests = 0;
  let broken = false;

  before(async () => {
    http = createServer((_req, res) => {
      requests += 1;
      if (broken) {
        res.statusCode = 500;
        res.end("down");
        return;
      }
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ mcps: [entry()] }));
    });
    await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/directory.json`;
  });
  after(() => http.close());

  test("downloads once, reuses the copy, and refreshes after ten minutes", async () => {
    let now = 0;
    const source = new DirectorySource(url, () => now);
    requests = 0;
    assert.equal((await source.listings()).length, 1);
    assert.equal((await source.find("prices"))?.name, "Crypto Prices");
    assert.equal(await source.find("nope"), undefined);
    assert.equal(requests, 1);
    now = 10 * 60_000 + 1;
    await source.listings();
    assert.equal(requests, 2);
  });

  test("keeps the last copy when the directory is down, and fails with none", async () => {
    let now = 0;
    const source = new DirectorySource(url, () => now);
    broken = false;
    await source.listings();
    broken = true;
    now = 11 * 60_000;
    assert.equal((await source.listings()).length, 1);
    await assert.rejects(
      new DirectorySource(url).listings(),
      /Could not read the directory at .*: HTTP 500/,
    );
    broken = false;
  });
});

describe("searching listed tools", () => {
  const listings: Listing[] = parseDirectory({
    mcps: [
      entry(),
      entry({
        id: "audit",
        name: "Solidity Audit",
        tagline: "Contract checks",
        description: "Static analysis for smart contracts.",
        endpoint: "https://audit.example",
        tags: ["security"],
        tools: [
          { name: "scan", description: "Scan a contract", priceUsdt: 1 },
          { name: "price_check", description: "Quote a scan", priceUsdt: 0 },
        ],
      }),
    ],
  });
  const names = (query: string, maxPriceUsd?: number) =>
    searchTools(listings, { query, maxPriceUsd }).map(
      (match) => `${match.listing.id}/${match.tool.name}`,
    );

  test("ranks a word in the tool name above the description and the server", () => {
    assert.deepEqual(names("price"), [
      "audit/price_check",
      "prices/get_price",
      "prices/get_history",
    ]);
    assert.deepEqual(names("security contract"), [
      "audit/scan",
      "audit/price_check",
    ]);
  });

  test("a tool that matches more of the query beats a stronger single match", () => {
    // "scan" is a tool's name on one server. "spot" and "token" are only
    // in a description on the other, but that is two of the three words.
    assert.deepEqual(names("spot token scan").slice(0, 2), [
      "prices/get_price",
      "audit/scan",
    ]);
  });

  test("ignores filler words and matches nothing for an unknown word", () => {
    assert.deepEqual(names("a tool for the candles"), ["prices/get_history"]);
    assert.deepEqual(names("weather"), []);
  });

  test("an empty query lists every tool, cheapest first, within a price", () => {
    assert.deepEqual(names(""), [
      "audit/price_check",
      "prices/get_price",
      "prices/get_history",
      "audit/scan",
    ]);
    assert.deepEqual(names("", 0.01), [
      "audit/price_check",
      "prices/get_price",
    ]);
    assert.equal(searchTools(listings, { limit: 1 }).length, 1);
  });
});

describe("what the wallet can do with a listing", () => {
  const caps = { maxPerCallUsdt: 0.25, confirmAboveUsdt: 0.05 };

  test("the caps decide between paying, asking and refusing", () => {
    assert.equal(capOutcome(0.049, caps), "auto");
    assert.equal(capOutcome(0.05, caps), "approval");
    assert.equal(capOutcome(0.25, caps), "approval");
    assert.equal(capOutcome(0.26, caps), "refused");
  });

  test("a listing is payable on the chains both sides share", () => {
    assert.deepEqual(
      payableChains({ chains: ["solana", "avalanche", "base"] }, [
        "base",
        "solana",
        "plasma",
      ]),
      ["base", "solana"],
    );
    assert.deepEqual(payableChains({ chains: ["avalanche"] }, ["base"]), []);
  });
});

describe("the connect snippet", () => {
  test("names one server, or the whole directory with no endpoint", () => {
    assert.deepEqual(connectSnippet("https://prices.example/mcp"), {
      mcpServers: {
        "prices-example": {
          command: "npx",
          args: ["paidmcp-client", "run", "https://prices.example"],
        },
      },
    });
    assert.deepEqual(connectSnippet(), {
      mcpServers: {
        paidmcp: { command: "npx", args: ["paidmcp-client", "directory"] },
      },
    });
  });
});

describe("listed payment addresses", () => {
  const WALLET = "0x4B0897b0513fdC7C541B6d9D7E929C4e5364D2dB";

  test("payTo is read per chain and keyed by the network it is paid on", () => {
    const [listing] = parseDirectory({
      mcps: [
        entry({
          payTo: {
            base: WALLET,
            solana: SOL_PAYEE,
            polygon: "0x1234",
            avalanche: WALLET,
            nochain: WALLET,
            arbitrum: 42,
          },
        }),
      ],
    });
    assert.deepEqual(listing.payTo, {
      [BASE_NETWORK_MAINNET]: WALLET,
      [SOLANA_MAINNET]: SOL_PAYEE,
    });
  });

  test("a listing without payTo, or with nothing usable in it, has none", () => {
    for (const payTo of [
      undefined,
      null,
      "0xabc",
      [WALLET],
      { polygon: "x" },
    ]) {
      const [listing] = parseDirectory({ mcps: [entry({ payTo })] });
      assert.equal(listing.id, "prices");
      assert.equal("payTo" in listing, false, JSON.stringify(payTo));
    }
  });

  test("only the listed address is paid on its chain; EVM case does not matter", () => {
    const listing = {
      name: "Crypto Prices",
      payTo: { [BASE_NETWORK_MAINNET]: WALLET },
    };
    assert.equal(
      listedPayeeRefusal(
        listing,
        BASE_NETWORK_MAINNET,
        WALLET.toLowerCase(),
        "USDC on Base",
      ),
      undefined,
    );
    assert.equal(
      listedPayeeRefusal(
        listing,
        BASE_NETWORK_MAINNET,
        EVM_PAYEE,
        "USDC on Base",
      ),
      `Crypto Prices asks to be paid at ${EVM_PAYEE} on USDC on Base, but its directory listing gives ${WALLET} as its wallet there`,
    );
    // No listed address for the chain: no limit.
    assert.equal(
      listedPayeeRefusal(
        listing,
        POLYGON_NETWORK,
        EVM_PAYEE,
        "USDC on Polygon",
      ),
      undefined,
    );
    assert.equal(
      listedPayeeRefusal(
        { name: "x" },
        BASE_NETWORK_MAINNET,
        EVM_PAYEE,
        "USDC on Base",
      ),
      undefined,
    );
  });

  test("Solana addresses compare exactly", () => {
    const listing = { name: "S", payTo: { [SOLANA_MAINNET]: SOL_PAYEE } };
    assert.equal(
      listedPayeeRefusal(listing, SOLANA_MAINNET, SOL_PAYEE, "USDC on Solana"),
      undefined,
    );
    assert.ok(
      listedPayeeRefusal(
        listing,
        SOLANA_MAINNET,
        SOL_PAYEE.toLowerCase(),
        "USDC on Solana",
      ),
    );
  });

  test("the listed price: unpriced tools are not paid, higher quotes are refused", () => {
    assert.match(
      listedPriceRefusal("t", undefined, 1n) ?? "",
      /no listed price/,
    );
    assert.equal(listedPriceRefusal("t", 1000n, 1000n), undefined);
    assert.equal(
      listedPriceRefusal("t", 1000n, 1001n),
      'the server asks $0.001001 for "t", more than its listed price of $0.001',
    );
  });

  test("a server is found by its endpoint", () => {
    const listings = parseDirectory({ mcps: [entry()] });
    assert.equal(listingAt(listings, "https://prices.example")?.id, "prices");
    assert.equal(listingAt(listings, "https://other.example"), undefined);
  });
});

describe("run and call: the checks of a listed server", () => {
  let http: HttpServer;
  let url = "";
  let broken = false;
  let requests = 0;
  const WALLET = "0x4B0897b0513fdC7C541B6d9D7E929C4e5364D2dB";

  before(async () => {
    http = createServer((_req, res) => {
      requests += 1;
      if (broken) {
        res.statusCode = 500;
        res.end("down");
        return;
      }
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ mcps: [entry({ payTo: { base: WALLET } })] }));
    });
    await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/directory.json`;
  });
  after(() => http.close());

  const guarded: Array<{
    payTo: string;
    listedPayTo?: Record<string, string>;
  }> = [];
  const guard = {
    check: async (
      requirement: PaymentRequirements,
      _asset: unknown,
      ctx: { listedPayTo?: Record<string, string> },
    ) => {
      guarded.push({
        payTo: String(requirement.payTo),
        listedPayTo: ctx.listedPayTo,
      });
      return undefined;
    },
  } as unknown as PayeeGuard;
  const base = { label: "USDC on Base" } as never;
  const requirement = (payTo: string) =>
    ({
      network: BASE_NETWORK_MAINNET,
      payTo,
    }) as unknown as PaymentRequirements;

  test("a listed server: the listed price and wallet apply", async () => {
    const logs: string[] = [];
    const checks = new SingleServerChecks("https://prices.example", {
      guard,
      log: (m) => logs.push(m),
      directoryUrl: url,
    });
    await checks.announce();
    assert.match(
      logs[0],
      /prices\.example is listed in the directory as "Crypto Prices"/,
    );
    await checks.scope.run("get_price", async () => {
      assert.equal(await checks.quoteCheck(10_000n), undefined);
      assert.match(
        (await checks.quoteCheck(10_001n)) ?? "",
        /^prices\.example is listed in the directory, and the server asks \$0\.010001 for "get_price", more than its listed price of \$0\.01$/,
      );
    });
    await checks.scope.run("unlisted", async () => {
      assert.match(
        (await checks.quoteCheck(1n)) ?? "",
        /"unlisted" has no listed price/,
      );
    });
    assert.match(
      (await checks.payeeCheck(requirement(EVM_PAYEE), base)) ?? "",
      /Crypto Prices asks to be paid at 0x2222.* but its directory listing gives 0x4B08/,
    );
    guarded.length = 0;
    assert.equal(await checks.payeeCheck(requirement(WALLET), base), undefined);
    assert.deepEqual(guarded, [
      { payTo: WALLET, listedPayTo: { [BASE_NETWORK_MAINNET]: WALLET } },
    ]);
  });

  test("a server that is not listed: only the checks every payment gets", async () => {
    const checks = new SingleServerChecks("https://other.example", {
      guard,
      log: () => {},
      directoryUrl: url,
    });
    await checks.scope.run("get_price", async () => {
      assert.equal(await checks.quoteCheck(10n ** 9n), undefined);
    });
    guarded.length = 0;
    assert.equal(
      await checks.payeeCheck(requirement(EVM_PAYEE), base),
      undefined,
    );
    assert.deepEqual(guarded, [{ payTo: EVM_PAYEE, listedPayTo: undefined }]);
  });

  test("a directory that cannot be read limits nothing, says so once, and is not asked on every payment", async () => {
    broken = true;
    requests = 0;
    const logs: string[] = [];
    let now = 0;
    const checks = new SingleServerChecks("https://prices.example", {
      guard,
      log: (m) => logs.push(m),
      directoryUrl: url,
      now: () => now,
    });
    await checks.scope.run("get_price", async () => {
      assert.equal(await checks.quoteCheck(10n ** 9n), undefined);
      assert.equal(await checks.quoteCheck(10n ** 9n), undefined);
    });
    assert.equal(requests, 1);
    assert.equal(logs.length, 1);
    assert.match(
      logs[0],
      /Could not read the directory .* the listed price and listed wallet of prices\.example are not checked/,
    );
    broken = false;
    now = 10 * 60_000 + 1;
    await checks.scope.run("get_price", async () => {
      assert.ok(await checks.quoteCheck(10n ** 9n));
    });
  });

  test("a local server is not looked up in the public directory", async () => {
    const checks = new SingleServerChecks("http://localhost:4021", {
      guard,
      log: () => {},
    });
    assert.equal(await checks.listing(), undefined);
  });
});
