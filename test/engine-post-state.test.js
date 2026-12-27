import { test } from "node:test";
import assert from "node:assert/strict";
import { Engine } from "../src/engine.js";

// Post-action AX capture runs AFTER steps already executed: an AX failure there (e.g. UIPI on an elevated window)
// must never be reported as the action step failing, which would make a model retry and double-act.
function fakeX({ keyImpl, axImpl }) {
  const calls = { key: 0, ax: 0 };
  return {
    calls,
    front: false,
    async key(app, key) { calls.key++; return keyImpl ? keyImpl(app, key) : "ok"; },
    async ax(app) { calls.ax++; return axImpl(app); },
    async frame() { return null; },
    lastSize() { return { width: 800, height: 600 }; },
    windowFrame() { return { x: 0, y: 0, width: 800, height: 600 }; },
  };
}

test("post-action ELEVATED_TARGET ax error does not mark a completed key press failed", async () => {
  const elevated = () => { const e = new Error("native ax: native ax: permission: elevated (msedge.exe)"); e.code = "ELEVATED_TARGET"; throw e; };
  const x = fakeX({ axImpl: elevated });
  const engine = new Engine(x, {});
  const res = await engine.plan({ app: "msedge", steps: [{ key: "Left" }] });
  assert.equal(res.ok, true);
  assert.equal(res.failed, null);
  assert.equal(x.calls.key, 1);
  assert.equal(x.calls.ax, 1);
  assert.match(res.state, /AX state unavailable after action/);
  assert.match(res.state, /permission: elevated/);
  assert.equal(res.events[0].note, "pressed");
});

test("post-action generic ax failure still keeps completed action ok and returns unavailable state", async () => {
  const x = fakeX({ axImpl: () => { throw new Error("unexpected helper pipe closed"); } });
  const engine = new Engine(x, {});
  const res = await engine.plan({ app: "msedge", steps: [{ key: "Right" }] });
  assert.equal(res.ok, true);
  assert.equal(res.failed, null);
  assert.match(res.state, /AX state unavailable/);
  assert.match(res.state, /unexpected helper pipe closed/);
});

test("a key action that itself fails with elevated still fails with ELEVATED_TARGET", async () => {
  const x = fakeX({
    axImpl: () => "Window: elevated",
    keyImpl: () => { const e = new Error("native key: native ax: permission: elevated (msedge.exe)"); e.code = "ELEVATED_TARGET"; throw e; },
  });
  const engine = new Engine(x, {});
  const res = await engine.plan({ app: "msedge", steps: [{ key: "Left" }] });
  assert.equal(res.ok, false);
  assert.equal(res.failed.code, "ELEVATED_TARGET");
  assert.equal(res.failed.elevated, true);
  assert.equal(x.calls.key, 1);
});

test("healthy post-action ax state is returned unchanged", async () => {
  const tree = 'Window: "2048 Harness"\n1 button';
  const x = fakeX({ axImpl: () => tree });
  const engine = new Engine(x, {});
  const res = await engine.plan({ app: "msedge", steps: [{ key: "Up" }] });
  assert.equal(res.ok, true);
  assert.equal(res.state, tree);
});
