import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  CLIENT_REVISION,
  connectReason,
  revisionRefusal,
} from "../src/proxy/revision.js";

describe("a server that refuses this client's MCP revision", () => {
  // What a server on the 2026-07-28 SDK answers when it is set to refuse
  // older clients, as the MCP SDK's transport reports it.
  const modernOnly = `Streamable HTTP error: Error POSTing to endpoint: {"jsonrpc":"2.0","error":{"code":-32022,"message":"Unsupported protocol version: ${CLIENT_REVISION}","data":{"supported":["2026-07-28"],"requested":"${CLIENT_REVISION}"}},"id":0}`;

  test("is explained with the revisions the server accepts", () => {
    assert.equal(
      revisionRefusal(modernOnly),
      `the server does not accept MCP revision ${CLIENT_REVISION}, the newest this client speaks (it accepts only 2026-07-28); a newer paidmcp-client may support it`,
    );
    assert.equal(
      connectReason(new Error(modernOnly)),
      revisionRefusal(modernOnly),
    );
  });

  test("is explained when the accepted revisions are written as text", () => {
    assert.match(
      revisionRefusal(
        "Bad Request: Unsupported protocol version: 2025-11-25 (supported versions: 2026-07-28, 2027-01-15)",
      ) ?? "",
      /\(it accepts only 2026-07-28, 2027-01-15\)/,
    );
  });

  test("is explained when the server names no revision", () => {
    assert.equal(
      revisionRefusal("Unsupported MCP-Protocol-Version."),
      `the server does not accept MCP revision ${CLIENT_REVISION}, the newest this client speaks; a newer paidmcp-client may support it`,
    );
  });

  test("any other failure keeps its own message", () => {
    assert.equal(revisionRefusal("fetch failed"), undefined);
    assert.equal(connectReason(new Error("fetch failed")), "fetch failed");
    assert.equal(connectReason("HTTP 500"), "HTTP 500");
  });
});
