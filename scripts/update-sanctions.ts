// Downloads the US Treasury OFAC SDN list and regenerates
// src/data/sanctioned-addresses.json, the sanctioned payment addresses the
// client refuses to pay. Run before a release: npm run update-sanctions
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SDN_URL, parseSdn } from "./sanctions.js";

const target = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "src",
  "data",
  "sanctioned-addresses.json",
);

const response = await fetch(SDN_URL, {
  signal: AbortSignal.timeout(5 * 60_000),
});
if (!response.ok) {
  throw new Error(`Could not download ${SDN_URL}: HTTP ${response.status}`);
}
const data = parseSdn(await response.text());
if (data.evm.length === 0) {
  // The list has carried EVM addresses since 2018; none means the format
  // changed, and an empty file would silently drop every refusal.
  throw new Error("The SDN list has no EVM addresses: check the format.");
}
writeFileSync(target, `${JSON.stringify(data, null, 2)}\n`);
console.log(
  `${target}: ${data.evm.length} EVM and ${data.solana.length} Solana addresses from the list published ${data.published}`,
);
