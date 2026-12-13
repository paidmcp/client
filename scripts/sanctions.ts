// Reads the digital currency addresses out of the US Treasury's OFAC SDN
// list (sdn.xml), for scripts/update-sanctions.ts. Kept apart from the
// download so it can be tested on a small fixture.
import { isAddress } from "@solana/kit";

/** Where Treasury publishes the SDN list as XML. */
export const SDN_URL =
  "https://sanctionslistservice.ofac.treas.gov/api/PublicationPreview/exports/SDN.XML";

export type SanctionedAddress = {
  address: string;
  /** The SDN entry's uid, to look the entry up. */
  uid: number;
  /** The currency codes the list gives the address under ("ETH", "USDT"). */
  types: string[];
};

export type SanctionsData = {
  source: string;
  list: string;
  /** The list's own publication date (YYYY-MM-DD). */
  published: string;
  /** When this copy was downloaded (YYYY-MM-DD). */
  fetched: string;
  /** EVM addresses, lowercase: one key controls the address on every EVM chain. */
  evm: SanctionedAddress[];
  /** Solana addresses (base58, case-sensitive). */
  solana: SanctionedAddress[];
};

const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
/** Currency codes whose addresses can be Solana accounts. */
const SOLANA_TYPES = new Set(["SOL", "USDC", "USDT"]);

const decode = (text: string) =>
  text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .trim();

const tag = (xml: string, name: string) => {
  const match = new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml);
  return match ? decode(match[1]) : undefined;
};

/** The list's publication date as YYYY-MM-DD (it is published as MM/DD/YYYY). */
function publishDate(xml: string): string {
  const raw = tag(xml, "Publish_Date") ?? "";
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(raw);
  if (!match) throw new Error(`Unexpected Publish_Date: "${raw}"`);
  return `${match[3]}-${match[1]}-${match[2]}`;
}

/**
 * The EVM and Solana addresses in sdn.xml: every "Digital Currency Address"
 * that is an EVM address (whatever chain the list files it under), and the
 * SOL, USDC and USDT ones that are Solana accounts.
 */
export function parseSdn(
  xml: string,
  fetched: Date = new Date(),
): SanctionsData {
  if (!xml.includes("<sdnList")) throw new Error("Not an SDN list");
  const evm = new Map<string, SanctionedAddress>();
  const solana = new Map<string, SanctionedAddress>();
  const add = (
    into: Map<string, SanctionedAddress>,
    address: string,
    uid: number,
    type: string,
  ) => {
    const known = into.get(address);
    if (known) {
      if (!known.types.includes(type)) known.types.push(type);
      return;
    }
    into.set(address, { address, uid, types: [type] });
  };
  for (const [block] of xml.matchAll(/<sdnEntry>[\s\S]*?<\/sdnEntry>/g)) {
    if (!block.includes("Digital Currency Address")) continue;
    const uid = Number(tag(block, "uid"));
    for (const [id] of block.matchAll(/<id>[\s\S]*?<\/id>/g)) {
      const type = /^Digital Currency Address - (.+)$/.exec(
        tag(id, "idType") ?? "",
      )?.[1];
      const number = tag(id, "idNumber");
      if (!type || !number) continue;
      if (EVM_ADDRESS.test(number)) {
        add(evm, number.toLowerCase(), uid, type);
      } else if (SOLANA_TYPES.has(type) && isAddress(number)) {
        add(solana, number, uid, type);
      }
    }
  }
  const sorted = (map: Map<string, SanctionedAddress>) =>
    [...map.values()].sort((a, b) => (a.address < b.address ? -1 : 1));
  return {
    source: SDN_URL,
    list: "OFAC Specially Designated Nationals and Blocked Persons List (SDN)",
    published: publishDate(xml),
    fetched: fetched.toISOString().slice(0, 10),
    evm: sorted(evm),
    solana: sorted(solana),
  };
}
