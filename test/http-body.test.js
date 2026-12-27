// The HTTP body boundary: every local JSON route shares these limits so a client cannot make
// the service buffer an unbounded body, and malformed payloads fail at the edge.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { readBody, readJson, readJsonObject, RequestBodyError } from "../src/http-body.js";

/** A stand-in for IncomingMessage: a readable stream plus its headers. */
function request(chunks, headers = {}) {
  return Object.assign(Readable.from(chunks), { headers });
}

test("readBody buffers the request and parses JSON", async () => {
  assert.deepEqual(await readJson(request([Buffer.from('{"a":'), Buffer.from("1}")])), { a: 1 });
});

test("an empty body gives the route its empty value", async () => {
  assert.deepEqual(await readJson(request([])), {});
  assert.equal(await readJson(request([]), { empty: undefined }), undefined);
  assert.deepEqual(await readJsonObject(request([])), {});
});

test("invalid JSON is a 400 boundary error", async () => {
  await assert.rejects(readJson(request([Buffer.from("{")])), (e) => e instanceof RequestBodyError && e.status === 400 && e.code === "invalid_json");
});

test("a non-object JSON body is rejected where an object is required", async () => {
  for (const text of ["[]", "null", '"x"', "3"]) {
    await assert.rejects(readJsonObject(request([Buffer.from(text)])), (e) => e instanceof RequestBodyError && e.status === 400 && e.code === "invalid_body");
  }
});

test("the bytes actually read are capped", async () => {
  await assert.rejects(readBody(request([Buffer.alloc(2), Buffer.alloc(3)]), { limit: 4 }), (e) => e.status === 413 && e.code === "body_too_large");
});

test("a declared Content-Length over the limit is refused before reading", async () => {
  const req = request([Buffer.alloc(8)], { "content-length": "8" });
  await assert.rejects(readBody(req, { limit: 4 }), (e) => e.status === 413);
});

test("a body that never arrives times out", async () => {
  const stalled = new Readable({ read() {} });
  Object.assign(stalled, { headers: {} });
  await assert.rejects(readBody(stalled, { timeoutMs: 20 }), (e) => e.status === 408 && e.code === "body_timeout");
});
