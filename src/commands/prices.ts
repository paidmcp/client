import { z } from "zod";
import type { UserConfig } from "../config.js";
import { formatUsd, toAtomic } from "../money.js";

/** How long to wait for a server's price list before giving up. */
const PRICE_LIST_TIMEOUT_MS = 10_000;
/** How many tool names to print per line before summarizing the rest. */
const MAX_NAMED = 5;

const PriceListSchema = z.object({
  tools: z.array(z.object({ name: z.string(), priceUsdt: z.number() })),
});

export type ToolPrice = { name: string; priceUsdt: number };

/**
 * Reads the price list that servers built from paidmcp/template publish at
 * GET /mcp/tools. Returns undefined when the server has none: prices are
 * then only known from the 402 answer to a real call. Nothing is called or
 * paid here.
 */
export async function fetchToolPrices(
  baseUrl: string,
): Promise<ToolPrice[] | undefined> {
  try {
    const response = await fetch(`${baseUrl}/mcp/tools`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(PRICE_LIST_TIMEOUT_MS),
    });
    if (!response.ok) return undefined;
    const parsed = PriceListSchema.safeParse(await response.json());
    return parsed.success ? parsed.data.tools : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Compares listed prices with the user's caps, as lines to print: which
 * tools the client would refuse (above the per-call cap) and which would
 * wait for approval.
 */
export function priceReport(
  tools: readonly ToolPrice[],
  cfg: Pick<UserConfig, "maxPerCallUsdt" | "confirmAboveUsdt">,
): string[] {
  const paid = tools
    .filter((tool) => tool.priceUsdt > 0)
    .sort((a, b) => a.priceUsdt - b.priceUsdt);
  if (paid.length === 0) return ["prices: the server lists no paid tools"];

  const usd = (value: number) => formatUsd(toAtomic(value));
  const low = usd(paid[0].priceUsdt);
  const high = usd(paid[paid.length - 1].priceUsdt);
  const lines = [
    `prices: ${paid.length} paid ${paid.length === 1 ? "tool" : "tools"}, ${low === high ? low : `${low} to ${high}`} per call`,
  ];
  const named = (list: readonly ToolPrice[]) =>
    list
      .slice(0, MAX_NAMED)
      .map((tool) => `${tool.name} (${usd(tool.priceUsdt)})`)
      .join(", ") +
    (list.length > MAX_NAMED ? `, and ${list.length - MAX_NAMED} more` : "");

  const refused = paid.filter((tool) => tool.priceUsdt > cfg.maxPerCallUsdt);
  const confirmed = paid.filter(
    (tool) =>
      tool.priceUsdt <= cfg.maxPerCallUsdt &&
      tool.priceUsdt >= cfg.confirmAboveUsdt,
  );
  if (refused.length > 0) {
    lines.push(
      `above your per-call cap of ${usd(cfg.maxPerCallUsdt)}, so refused until you raise maxPerCallUsdt: ${named(refused)}`,
    );
  }
  if (confirmed.length > 0) {
    lines.push(
      `at or above ${usd(cfg.confirmAboveUsdt)}, so they wait for your approval (refused if your MCP client cannot show prompts): ${named(confirmed)}`,
    );
  }
  if (refused.length === 0 && confirmed.length === 0) {
    lines.push("every listed price is within your caps, with no prompt");
  }
  return lines;
}
