import { test } from "node:test";
import assert from "node:assert/strict";
import { NativeClient } from "../src/executor/native/client.js";

// Feed a reply through the socket string parser as if the OS split it at arbitrary chunk sizes.
function client() { return new NativeClient({ path: "unused", log: () => {} }); }
function expect(c, id, op = "frame") {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("reply was not parsed")), 1000);
    c.pending.set(id, { op, resolve, reject, timer });
  });
}
function split(line, size) {
  const out = [];
  for (let i = 0; i < line.length; i += size) out.push(line.slice(i, i + size));
  return out;
}

test("a large reply split across many socket chunks is parsed once, at its newline", async () => {
  const c = client();
  const png = "A".repeat(4 * 1024 * 1024);
  const line = `${JSON.stringify({ id: 7, ok: true, png })}\n`;
  const got = expect(c, 7);
  for (const chunk of split(line, 64 * 1024)) c.data(chunk);
  const msg = await got;
  assert.equal(msg.png.length, png.length);
  assert.equal(c.chunks.length, 0, "the line buffer is empty after the newline");
});

test("multiple replies in one chunk and a trailing partial line are both handled", async () => {
  const c = client();
  const a = expect(c, 1, "ax");
  const b = expect(c, 2, "hash");
  const third = expect(c, 3, "hash");
  const first = `${JSON.stringify({ id: 1, ok: true, text: "one" })}\n${JSON.stringify({ id: 2, ok: true, hash: "h" })}\n`;
  const tail = `${JSON.stringify({ id: 3, ok: true, hash: "late" })}`;
  c.data(first + tail.slice(0, 20));
  c.data(tail.slice(20) + "\n");
  assert.equal((await a).text, "one");
  assert.equal((await b).hash, "h");
  assert.equal((await third).hash, "late");
});

test("an error reply split across chunks still rejects with the helper error", async () => {
  const c = client();
  const got = expect(c, 9, "click");
  const line = `${JSON.stringify({ id: 9, ok: false, error: "permission: accessibility" })}\n`;
  for (const chunk of split(line, 7)) c.data(chunk);
  await assert.rejects(got, /native click: permission: accessibility/);
});
