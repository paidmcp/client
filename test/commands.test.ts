import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { after, describe, test } from "node:test";
import { acceptedAssets } from "../src/chains/chains.js";
import {
  confirmAtTerminal,
  parseToolArguments,
  resultText,
  toolLines,
} from "../src/commands/call.js";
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

describe("spend by server", () => {
  const now = new Date("2026-12-06T10:00:00Z");
  const history = [{ day: "2026-12-06", amount: 300_000n }];
  const servers = [
    { server: "a.example", amount: 200_000n },
    { server: "b.example", amount: 100_000n },
  ];

  test("lists what each server was paid today", () => {
    const lines = spendReport({ maxDailyUsdt: 10 }, history, now, servers);
    const at = lines.indexOf("By server today:");
    assert.ok(at > 0, lines.join("\n"));
    assert.deepEqual(lines.slice(at + 1, at + 3), [
      "  a.example  $0.2",
      "  b.example  $0.1",
    ]);
  });

  test("names the cap per server when one is set", () => {
    const text = spendReport(
      { maxDailyUsdt: 10, maxPerServerDailyUsdt: 1 },
      history,
      now,
      servers,
    ).join("\n");
    assert.match(text, /By server today \(each capped at \$1 a day\):/);
  });

  test("says nothing about servers when none was paid today", () => {
    const text = spendReport({ maxDailyUsdt: 10 }, history, now).join("\n");
    assert.doesNotMatch(text, /By server/);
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

describe("call", () => {
  test("arguments are one JSON object, or nothing", () => {
    assert.deepEqual(parseToolArguments(), {});
    assert.deepEqual(parseToolArguments(" "), {});
    assert.deepEqual(parseToolArguments('{"symbol":"BTC","limit":2}'), {
      symbol: "BTC",
      limit: 2,
    });
    assert.throws(() => parseToolArguments("symbol=BTC"), /not valid JSON/);
    assert.throws(() => parseToolArguments('["BTC"]'), /one JSON object/);
    assert.throws(() => parseToolArguments("null"), /one JSON object/);
  });

  test("a tool list shows prices, arguments and which are optional", () => {
    const lines = toolLines(
      [
        {
          name: "get_price",
          description: "Current price of a token.",
          inputSchema: {
            type: "object",
            properties: {
              symbol: { type: "string" },
              currency: { type: "string" },
            },
            required: ["symbol"],
          },
        },
        { name: "health", inputSchema: { type: "object" } },
        { name: "unlisted", inputSchema: { type: "object", properties: {} } },
      ],
      [
        { name: "get_price", priceUsdt: 0.001 },
        { name: "health", priceUsdt: 0 },
      ],
    );
    assert.deepEqual(lines, [
      "get_price  $0.001 per call",
      "  arguments: symbol (string), currency? (string)",
      "  Current price of a token.",
      "health  free",
      "  arguments: no arguments",
      "unlisted",
      "  arguments: no arguments",
    ]);
    assert.deepEqual(toolLines([], undefined), ["The server lists no tools."]);
  });

  test("a result prints its text, and says what it left out", () => {
    assert.equal(
      resultText({
        content: [
          { type: "text", text: "one" },
          { type: "image", data: "AAAA", mimeType: "image/png" },
        ],
      }),
      "one\n[image content, not shown]",
    );
    assert.equal(
      resultText({ content: [], structuredContent: { answer: 42 } }),
      '{\n  "answer": 42\n}',
    );
  });

  const terminal = (isTTY: boolean) => {
    const input = Object.assign(new PassThrough(), { isTTY });
    const output = Object.assign(new PassThrough(), { isTTY });
    let shown = "";
    output.on("data", (chunk) => (shown += String(chunk)));
    return { input, output, shown: () => shown };
  };

  test("approval is asked on the terminal, and only yes approves", async () => {
    for (const [answer, approved] of [
      ["y", true],
      ["YES", true],
      ["", false],
      ["n", false],
      ["yeah", false],
    ] as const) {
      const io = terminal(true);
      const decision = confirmAtTerminal("Pay $0.10 to example.com?", 0.05, io);
      io.input.write(`${answer}\n`);
      assert.equal((await decision).approved, approved, `answer "${answer}"`);
      assert.match(io.shown(), /Pay \$0\.10 to example\.com\? \[y\/N\] /);
    }
  });

  test("with no terminal, a payment that needs approval is refused", async () => {
    const io = terminal(false);
    const decision = await confirmAtTerminal("Pay?", 0.05, io);
    assert.equal(decision.approved, false);
    assert.match(decision.reason, /no terminal to ask on/);
    assert.match(decision.reason, /confirmAboveUsdt=0\.05/);
    assert.equal(io.shown(), "");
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
