import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { normalizeEndpoint } from "../src/endpoint.js";

describe("normalizeEndpoint", () => {
  test("requires https except for localhost", () => {
    assert.throws(() => normalizeEndpoint("http://example.com"), /plain http/);
    assert.equal(
      normalizeEndpoint("http://localhost:4021"),
      "http://localhost:4021",
    );
    assert.equal(
      normalizeEndpoint("http://127.0.0.1:4021/"),
      "http://127.0.0.1:4021",
    );
  });

  test("strips a trailing /mcp and slashes", () => {
    assert.equal(normalizeEndpoint("https://host.dev/mcp"), "https://host.dev");
    assert.equal(
      normalizeEndpoint("https://host.dev/api/"),
      "https://host.dev/api",
    );
  });

  test("rejects credentials, queries and invalid URLs", () => {
    assert.throws(() => normalizeEndpoint("https://u:p@host.dev"));
    assert.throws(() => normalizeEndpoint("https://host.dev?x=1"));
    assert.throws(() => normalizeEndpoint("not a url"));
  });
});
