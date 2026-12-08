import { LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/sdk/types.js";

/** The newest MCP revision this client speaks; it is the one it asks for. */
export const CLIENT_REVISION = LATEST_PROTOCOL_VERSION;

/**
 * Says so in plain words when a server turned down this client's MCP
 * revision. A server on revision 2026-07-28 still answers older clients by
 * default, but its owner can switch that off; the refusal then arrives as a
 * JSON-RPC error that names the revisions the server accepts.
 */
export function revisionRefusal(text: string): string | undefined {
  if (!/unsupported (mcp[- ])?protocol[- ]version/i.test(text)) return;
  const listed = /\bsupported\b[^:]*:\s*\[?([^\]}]*)/i.exec(text)?.[1] ?? "";
  const accepted = [...new Set(listed.match(/\d{4}-\d{2}-\d{2}/g) ?? [])];
  const accepts =
    accepted.length > 0 ? ` (it accepts only ${accepted.join(", ")})` : "";
  return `the server does not accept MCP revision ${CLIENT_REVISION}, the newest this client speaks${accepts}; a newer paidmcp-client may support it`;
}

/** Why connecting failed, as one line without a full stop at the end. */
export function connectReason(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return revisionRefusal(message) ?? message;
}
