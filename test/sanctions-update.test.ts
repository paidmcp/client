// scripts/update-sanctions.ts regenerates the bundled sanctions list from
// the Treasury's sdn.xml. The parser is tested on a small file in the same
// format.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { SDN_URL, parseSdn } from "../scripts/sanctions.js";

const entry = (uid: number, ids: Array<[string, string]>, name = "NAME") => `
  <sdnEntry>
    <uid>${uid}</uid>
    <lastName>${name}</lastName>
    <sdnType>Entity</sdnType>
    <idList>
${ids
  .map(
    ([type, number], i) => `      <id>
        <uid>${uid * 10 + i}</uid>
        <idType>${type}</idType>
        <idNumber>${number}</idNumber>
      </id>`,
  )
  .join("\n")}
    </idList>
  </sdnEntry>`;

const SDN = `<?xml version="1.0" standalone="yes"?>
<sdnList xmlns="https://sanctionslistservice.ofac.treas.gov/api/PublicationPreview/exports/XML">
  <publshInformation>
    <Publish_Date>12/10/2026</Publish_Date>
    <Record_Count>4</Record_Count>
  </publshInformation>
${entry(1, [["Passport", "X123"]])}
${entry(2, [
  [
    "Digital Currency Address - ETH",
    "0x098B716B8Aaf21512996dC57EB0615e2383E2f96",
  ],
  [
    "Digital Currency Address - USDT",
    "0x098b716b8aaf21512996dc57eb0615e2383e2f96",
  ],
  ["Digital Currency Address - XBT", "1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2"],
  ["Digital Currency Address - TRX", "TA3941uFAvmVibSkQ6fMJXxmaSNovX86mz"],
])}
${entry(3, [
  [
    "Digital Currency Address - SOL",
    "42RLPACwZPx3vYYmxSueqsogfynBDqXK298EDsNoyoHi",
  ],
  [
    "Digital Currency Address - ARB",
    "0x4f47bc496083c727c5fbe3ce9cdf2b0f6496270c",
  ],
  ["Digital Currency Address - USDT", "TBATDh41qMQ1yeVYecneEvhpfayYmkAQWS"],
])}
</sdnList>`;

describe("reading the SDN list", () => {
  test("keeps EVM addresses under any currency, and Solana accounts", () => {
    const data = parseSdn(SDN, new Date("2026-12-13T10:00:00Z"));
    assert.equal(data.source, SDN_URL);
    assert.equal(data.published, "2026-12-10");
    assert.equal(data.fetched, "2026-12-13");
    assert.deepEqual(data.evm, [
      {
        address: "0x098b716b8aaf21512996dc57eb0615e2383e2f96",
        uid: 2,
        types: ["ETH", "USDT"],
      },
      {
        address: "0x4f47bc496083c727c5fbe3ce9cdf2b0f6496270c",
        uid: 3,
        types: ["ARB"],
      },
    ]);
    // Bitcoin and Tron addresses are not on chains this client pays on.
    assert.deepEqual(data.solana, [
      {
        address: "42RLPACwZPx3vYYmxSueqsogfynBDqXK298EDsNoyoHi",
        uid: 3,
        types: ["SOL"],
      },
    ]);
  });

  test("refuses a file that is not the SDN list", () => {
    assert.throws(() => parseSdn("<html></html>"), /Not an SDN list/);
    assert.throws(
      () => parseSdn("<sdnList><Publish_Date>soon</Publish_Date></sdnList>"),
      /Unexpected Publish_Date/,
    );
  });
});
