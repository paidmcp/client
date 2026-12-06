import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { acceptedAssets } from "../src/chains/chains.js";
import {
  TESTNET_FAUCET_URL,
  fundingInstructions,
} from "../src/commands/fund.js";
import { priceReport } from "../src/commands/prices.js";
import { spendReport } from "../src/commands/spend.js";
import { SpendLedger } from "../src/payments/ledger.js";

const dir = mkdtempSync(join(tmpdir(), "paidmcp-commands-"));
after(() => rmSync(dir, { recursive: true, force: true }));

const wallet = {
  evm: "0x1111111111111111111111111111111111111111",
  svm: "So1anaAddressxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
};

describe("fund", () => {
  test("test mode points at the faucet and lists each testnet address", () => {
    const text = fundingInstructions(
      {
        networkMode: "test",
        accepted: acceptedAssets({ networkMode: "test" }),
        maxDailyUsdt: 10,
      },
      wallet,
    ).join("\n");
    assert.match(text, new RegExp(TESTNET_FAUCET_URL));
    assert.match(text, new RegExp(`USDC on Base Sepolia\\s+${wallet.evm}`));
    assert.match(text, new RegExp(`USDC on Solana devnet\\s+${wallet.svm}`));
    assert.doesNotMatch(text, /real money/);
  });

  test("live mode lists every chain, warns about real money, no faucet", () => {
    const accepted = acceptedAssets({ networkMode: "live" });
    const text = fundingInstructions(
      { networkMode: "live", accepted, maxDailyUsdt: 10 },
      wallet,
    ).join("\n");
    for (const asset of accepted) assert.ok(text.includes(asset.label));
    assert.match(text, /real money/);
    assert.match(text, /daily cap is \$10/);
    assert.doesNotMatch(text, /faucet/);
  });

  test("only the configured networks are shown", () => {
    const text = fundingInstructions(
      {
        networkMode: "live",
        accepted: acceptedAssets({ networkMode: "live", networks: ["base"] }),
        maxDailyUsdt: 10,
      },
      wallet,
    ).join("\n");
    assert.match(text, /USDC on Base/);
    assert.doesNotMatch(text, /Solana|Plasma|Polygon/);
  });
});

describe("spend", () => {
  const now = new Date("2026-12-06T12:00:00Z");

  test("an empty ledger says nothing was paid", () => {
    const lines = spendReport({ maxDailyUsdt: 10 }, [], now);
    assert.match(lines[0], /\$0 of the \$10 daily cap, \$10 left/);
    assert.equal(lines[1], "No payments recorded yet.");
  });

  test("shows today against the cap and each day, newest first", () => {
    const ledger = new SpendLedger(join(dir, "spend.json"));
    assert.ok(ledger.reserve(250_000n, 10_000_000n, now));
    assert.ok(
      ledger.reserve(1_500_000n, 10_000_000n, new Date("2026-12-04T09:00:00Z")),
    );
    const history = ledger.history();
    assert.deepEqual(
      history.map((entry) => entry.day),
      ["2026-12-06", "2026-12-04"],
    );
    const text = spendReport({ maxDailyUsdt: 10 }, history, now).join("\n");
    assert.match(text, /\$0\.25 of the \$10 daily cap, \$9\.75 left/);
    assert.ok(
      text.indexOf("2026-12-06  $0.25") < text.indexOf("2026-12-04  $1.5"),
    );
  });

  test("reading the history does not create or change the ledger", () => {
    const path = join(dir, "untouched.json");
    assert.deepEqual(new SpendLedger(path).history(), []);
    assert.throws(() => readFileSync(path));
  });

  test("a day over the cap shows nothing left, never a negative amount", () => {
    const lines = spendReport(
      { maxDailyUsdt: 1 },
      [{ day: "2026-12-06", amount: 3_000_000n }],
      now,
    );
    assert.match(lines[0], /\$3 of the \$1 daily cap, \$0 left/);
  });
});

describe("doctor price check", () => {
  const caps = { maxPerCallUsdt: 0.25, confirmAboveUsdt: 0.05 };

  test("prices within the caps need no action", () => {
    const lines = priceReport(
      [
        { name: "a", priceUsdt: 0.001 },
        { name: "b", priceUsdt: 0.01 },
      ],
      caps,
    );
    assert.equal(lines[0], "prices: 2 paid tools, $0.001 to $0.01 per call");
    assert.match(lines[1], /within your caps/);
  });

  test("names tools above the per-call cap and tools that need approval", () => {
    const lines = priceReport(
      [
        { name: "cheap", priceUsdt: 0.001 },
        { name: "asks", priceUsdt: 0.05 },
        { name: "edge", priceUsdt: 0.25 },
        { name: "scan", priceUsdt: 5 },
      ],
      caps,
    );
    const refused = lines.find((line) => line.includes("refused until"));
    const confirmed = lines.find((line) => line.includes("approval"));
    assert.match(refused ?? "", /scan \(\$5\)/);
    assert.doesNotMatch(refused ?? "", /edge/);
    assert.match(confirmed ?? "", /asks \(\$0\.05\), edge \(\$0\.25\)/);
    assert.doesNotMatch(confirmed ?? "", /cheap|scan/);
  });

  test("free tools are ignored and long lists are shortened", () => {
    assert.deepEqual(priceReport([{ name: "free", priceUsdt: 0 }], caps), [
      "prices: the server lists no paid tools",
    ]);
    const many = Array.from({ length: 8 }, (_, i) => ({
      name: `t${i}`,
      priceUsdt: 1,
    }));
    const lines = priceReport(many, caps);
    assert.equal(lines[0], "prices: 8 paid tools, $1 per call");
    assert.match(lines[1], /and 3 more/);
  });
});

describe("registry metadata", () => {
  const read = (name: string) =>
    JSON.parse(
      readFileSync(join(import.meta.dirname, "..", name), "utf8"),
    ) as Record<string, unknown>;

  test("server.json matches package.json, so a release cannot drift", () => {
    const pkg = read("package.json");
    const server = read("server.json") as {
      name: string;
      version: string;
      description: string;
      packages: Array<{ identifier: string; version: string }>;
    };
    assert.equal(server.name, pkg.mcpName);
    assert.equal(server.version, pkg.version);
    assert.equal(server.packages[0].identifier, pkg.name);
    assert.equal(server.packages[0].version, pkg.version);
    // The registry rejects descriptions longer than 100 characters.
    assert.ok(server.description.length <= 100);
  });
});
