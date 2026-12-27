import { test } from "node:test";
import assert from "node:assert/strict";
import { Engine } from "../src/engine.js";

// A fake executor with just the operations the wait/screen paths use.
function fake(over = {}) {
  const calls = { ax: 0, hash: 0, frame: 0, type: 0 };
  return {
    calls,
    async ax() { calls.ax++; return "0 window Notes"; },
    async frame() { calls.frame++; return Buffer.alloc(0); },
    async hash() { calls.hash++; return "same"; },
    async type() { calls.type++; },
    async click() {},
    ...over,
  };
}

test("screen_changed with no prior action waits instead of reporting an immediate change", async () => {
  const x = fake();
  const engine = new Engine(x, { check: async () => ({ yes: false, raw: "no" }) }, { pollMs: 1 });
  const before = Date.now();
  const r = await engine.plan({ app: "Notes", steps: [], until: { screen_changed: true }, timeout_ms: 30 });
  assert.equal(r.ok, false);
  assert.match(r.failed.error, /condition .* not met in 30 ms/);
  assert.ok(x.calls.hash >= 2, "one baseline hash and at least one poll");
  assert.ok(Date.now() - before < 1000, "honours the short timeout");
});

test("screen_changed hashes only before the action it follows, and waits for that action's change", async () => {
  let revision = 0;
  const x = fake({
    async hash() { x.calls.hash++; return String(revision); },
    async type() { x.calls.type++; revision++; },
  });
  const engine = new Engine(x, null, { pollMs: 1 });
  const r = await engine.plan({ app: "Notes", steps: [{ type: "a" }, { type: "b" }, { type: "c" }], until: { screen_changed: true }, timeout_ms: 100 });
  assert.equal(r.ok, true);
  assert.equal(r.events.at(-1).note, "screen changed after 1 poll(s)");
  assert.equal(x.calls.type, 3);
  assert.equal(x.calls.hash, 2, "one pre-action baseline and one poll, not one hash before every step");
});

test("a screen_changed wait after another wait takes a fresh baseline", async () => {
  const x = fake();
  const engine = new Engine(x, null, { pollMs: 1 });
  const r = await engine.plan({ app: "Notes", steps: [{ wait: { ax_contains: "Notes" } }, { wait: { screen_changed: true } }], timeout_ms: 25 });
  assert.equal(r.ok, false);
  assert.match(r.failed.error, /screen_changed/);
  assert.ok(x.calls.hash >= 2, "baseline and poll");
});

test("a hung vision wait is cut off at timeout_ms rather than at the model's own timeout", async () => {
  let seen = null;
  const x = fake();
  const vision = {
    check(_frame, _question, opts) {
      seen = opts?.signal;
      return new Promise(() => {}); // a model that never answers
    },
  };
  const engine = new Engine(x, vision, { pollMs: 5 });
  const before = Date.now();
  const r = await engine.plan({ app: "Notes", steps: [], until: { vision: "is it done?" }, timeout_ms: 35 });
  assert.equal(r.ok, false);
  assert.match(r.failed.error, /not met in 35 ms/);
  assert.ok(Date.now() - before < 500, "the wait did not wait for the provider's 60 s timeout");
  assert.equal(seen.aborted, true, "the model call received and observed the deadline");
});
