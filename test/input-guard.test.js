import { test } from "node:test";
import assert from "node:assert/strict";
import { decidePhysicalAllowed, physicalAllowed } from "../src/executor/input-guard.js";
import { batchBlockReason, batchLimit, planBatches, validateBatch } from "../src/agent/pacing.js";

test("decidePhysicalAllowed blocks game foreground and active user, allows idle user without game", () => {
  assert.equal(decidePhysicalAllowed({ game_foreground: "cs2.exe", idle_ms: 9000, busy: false }).ok, false);
  assert.equal(decidePhysicalAllowed({ game_foreground: "cs2.exe", idle_ms: 9000, busy: false }).reason.includes("cs2.exe"), true);
  assert.equal(decidePhysicalAllowed({ game_foreground: null, idle_ms: 40, busy: true }, { quietMs: 800 }).ok, false);
  assert.equal(decidePhysicalAllowed({ game_foreground: null, idle_ms: 4000, busy: false }, { quietMs: 800 }).ok, true);
  assert.equal(decidePhysicalAllowed(null).ok, true);
});

test("physicalAllowed caches helper idle_state and honours env overrides", async () => {
  let calls = 0;
  const client = { async call(op) { assert.equal(op, "idle_state"); calls++; return { game_foreground: "cs2.exe", idle_ms: 50, busy: true }; } };
  const now = 1000;
  const r1 = await physicalAllowed(client, { now: () => now, ttlMs: 200 });
  const r2 = await physicalAllowed(client, { now: () => now + 100, ttlMs: 200 });
  assert.equal(r1.ok, false);
  assert.equal(r2.ok, false);
  assert.equal(calls, 1, "cached within ttl");
  const allowed = await physicalAllowed(client, { now: () => now, env: { CODESKYDIVE_ALLOW_STEAL: "1" } });
  assert.equal(allowed.ok, true, "explicit env override allows");
});

test("pacing: targeted clicks batch up to limit while blind coordinate clicks are rejected", () => {
  const okBatch = [{ click: 12 }, { click: 13 }];
  assert.equal(validateBatch(okBatch).executed.length, 2);
  assert.equal(validateBatch(okBatch).reason, "");
  assert.equal(batchLimit(okBatch), 2);
  assert.equal(batchBlockReason({ click: [10, 20] }).includes("blind coordinate click"), true);
  assert.match(batchBlockReason({ open_app: "notepad" }), /not a safe batch|must run alone/);
  const groups = planBatches([{ key: "Tab" }, { click: 1 }, { click: 2 }, { click: 3 }, { open_app: "x" }]);
  for (const g of groups) {
    assert.equal(g.some((s) => s.open_app) && g.length > 1, false, "blockers run in singleton batches");
    assert.equal(g.filter((s) => s.click != null).length <= 2, true, "at most MAX_BATCH_CLICKS clicks per batch");
  }
  assert.deepEqual(groups.at(-1), [{ open_app: "x" }]);
});
