/**
 * Normalizes a paid MCP endpoint to its base URL. Requires https, except for
 * local development hosts, so a network attacker cannot rewrite the payee.
 * A trailing "/mcp" is removed because the client appends it.
 */
export function normalizeEndpoint(endpoint: string): string {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new Error(`Invalid endpoint URL: ${endpoint}`);
  }
  if (url.protocol === "http:" && !isLocalHost(url.hostname)) {
    throw new Error(
      `Refusing plain http endpoint ${endpoint}: payment details could be altered in transit. Use https.`,
    );
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error(`Unsupported endpoint protocol: ${url.protocol}`);
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error(
      "Endpoint must not contain credentials, a query or a fragment.",
    );
  }
  return `${url.origin}${url.pathname}`
    .replace(/\/+$/, "")
    .replace(/\/mcp$/, "");
}

export function isLocalHost(hostname: string): boolean {
  return ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
}
