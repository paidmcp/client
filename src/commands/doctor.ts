import { loadConfig } from "../config.js";
import { normalizeEndpoint } from "../endpoint.js";
import { CLIENT_REVISION, revisionRefusal } from "../proxy/revision.js";
import { version } from "../version.js";
import { fetchToolPrices, priceReport } from "./prices.js";

export async function runDoctor(endpoint?: string): Promise<void> {
  const cfg = loadConfig();
  console.log("paidmcp doctor");
  console.log("- config loaded:", cfg.networkMode, "mode");
  for (const asset of cfg.accepted) {
    console.log(`- pays in ${asset.label} (rpc ${asset.rpcUrl})`);
  }
  console.log(
    `- caps (USD): per call ${cfg.maxPerCallUsdt}, per session ${cfg.maxSessionUsdt}, per day ${cfg.maxDailyUsdt}; confirm at ${cfg.confirmAboveUsdt}+`,
  );
  if (cfg.maxPerServerDailyUsdt !== undefined) {
    console.log(
      `- each server is capped at ${cfg.maxPerServerDailyUsdt} per day (maxPerServerDailyUsdt)`,
    );
  }
  if (cfg.confirmPayeeChange) {
    console.log(
      "- a changed payment address needs your approval (confirmPayeeChange)",
    );
  }
  for (const warning of cfg.warnings) console.log("- warning:", warning);
  if (!endpoint) {
    console.log('- endpoint check skipped (pass "paidmcp doctor <endpoint>")');
    return;
  }

  let baseUrl: string;
  try {
    baseUrl = normalizeEndpoint(endpoint);
  } catch (error) {
    console.log("- endpoint:", (error as Error).message);
    return;
  }
  const response = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: CLIENT_REVISION,
        capabilities: {},
        clientInfo: { name: "paidmcp-doctor", version },
      },
    }),
  }).catch((error: unknown) => error as Error);
  if (response instanceof Error) {
    console.log(`- endpoint: ${baseUrl}/mcp unreachable (${response.message})`);
    return;
  }
  const text = await response.text();
  const serverName = /"serverInfo"\s*:\s*\{[^}]*"name"\s*:\s*"([^"]+)"/.exec(
    text,
  )?.[1];
  if (response.ok && serverName) {
    console.log(`- endpoint: ${baseUrl}/mcp OK (MCP server "${serverName}")`);
  } else {
    const refusal = revisionRefusal(text);
    console.log(
      refusal
        ? `- endpoint: ${baseUrl}/mcp cannot be used: ${refusal}`
        : `- endpoint: ${baseUrl}/mcp did not answer MCP initialize (HTTP ${response.status})`,
    );
    return;
  }

  const prices = await fetchToolPrices(baseUrl);
  if (!prices) {
    console.log(
      "- prices: this server publishes no price list; each price is shown when a tool is called, before anything is paid",
    );
    return;
  }
  for (const line of priceReport(prices, cfg)) console.log(`- ${line}`);
}
