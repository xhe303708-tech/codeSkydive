import { test } from "node:test";
import assert from "node:assert/strict";
import { isLoopbackHost, isLoopbackOrigin } from "../src/local-request.js";

test("Host must name loopback, including a port or IPv6 brackets", () => {
  for (const ok of ["127.0.0.1:18790", "localhost:18790", "[::1]:18790", "LOCALHOST:1", "127.0.0.1", "localhost.", "[0:0:0:0:0:0:0:1]:9"]) {
    assert.equal(isLoopbackHost(ok), true, ok);
  }
  for (const bad of ["evil.example:18790", "127.0.0.1.evil.example", "127.0.0.1@evil.example", "127.0.0.1:18790/x", "127.0.0.1:99999", "::1", "", " ", null, undefined]) {
    assert.equal(isLoopbackHost(bad), false, String(bad));
  }
});

test("a browser Origin must itself be loopback; native requests have no Origin", () => {
  for (const ok of [undefined, null, "http://127.0.0.1:18790", "https://localhost:3000", "http://[::1]:18790", "http://localhost."]) {
    assert.equal(isLoopbackOrigin(ok), true, String(ok));
  }
  for (const bad of ["null", "https://evil.example", "http://localhost.evil.example", "chrome-extension://abc", "file:///tmp/x", "not a url", "https://user@127.0.0.1", "ftp://127.0.0.1"]) {
    assert.equal(isLoopbackOrigin(bad), false, bad);
  }
});
