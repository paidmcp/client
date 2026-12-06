import { normalizeEndpoint } from "../endpoint.js";

function serverNameFromEndpoint(endpoint: string): string {
  const host = new URL(endpoint).hostname.toLowerCase();
  return host.replace(/[^a-z0-9-]/g, "-") || "paid-mcp";
}

/**
 * The MCP client config for one paid server, or, with no endpoint, for
 * directory mode: one entry that reaches every listed server.
 */
export function connectSnippet(endpoint?: string): {
  mcpServers: Record<string, { command: string; args: string[] }>;
} {
  if (!endpoint) {
    return {
      mcpServers: {
        paidmcp: { command: "npx", args: ["paidmcp-client", "directory"] },
      },
    };
  }
  const baseUrl = normalizeEndpoint(endpoint);
  return {
    mcpServers: {
      [serverNameFromEndpoint(baseUrl)]: {
        command: "npx",
        args: ["paidmcp-client", "run", baseUrl],
      },
    },
  };
}

export function printConnectSnippet(endpoint?: string): void {
  console.log(
    endpoint
      ? "Add this to your Cursor or Claude Desktop MCP config:"
      : "Add this to your Cursor or Claude Desktop MCP config to reach every server listed on paidmcp.dev:",
  );
  console.log(JSON.stringify(connectSnippet(endpoint), null, 2));
}
