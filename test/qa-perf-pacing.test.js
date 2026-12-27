// QA plan-pacing regressions (offline):
// 1) all calls of one AgentRun turn run through ActionScheduler lanes: calls on the same app are
//    serialized in emitted order, another app is not blocked behind them, and endTurn resets each
//    touched app exactly once;
// 2) the pure pacing batch planner partitions any mixed step list without losing/reordering a step,
//    caps targeted clicks at MAX_BATCH_CLICKS and keeps blind/destructive/blocked steps alone.
import { test } from "node:test";
import assert from "node:assert/strict";
import { AgentRun } from "../src/agent/loop.js";
import { Engine } from "../src/engine.js";
import { ActionScheduler } from "../src/action-scheduler.js";
import { Lanes } from "../src/lanes.js";
import { MAX_BATCH_CLICKS, MAX_BATCH_INPUT, batchBlockReason, planBatches } from "../src/agent/pacing.js";

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const call = (id, name, args) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });

test("QA-PACING-1: same-app calls stay ordered and serialized, other apps overlap, each app resets once", async () => {
  const active = new Map();
  const maxActive = new Map();
  const keyLog = [];
  const resets = [];
  const x = {
    concurrent: true,
    canQuit: true,
    laneKey: async (app) => String(app).toLowerCase(),
    ax: async () => "1 button OK",
    reset: async (...apps) => { resets.push(apps); },
    key: async (app, key) => {
      active.set(app, (active.get(app) ?? 0) + 1);
      maxActive.set(app, Math.max(maxActive.get(app) ?? 0, active.get(app)));
      keyLog.push(`start:${app}:${key}`);
      await sleep(10);
      keyLog.push(`end:${app}:${key}`);
      active.set(app, active.get(app) - 1);
      return "ok";
    },
  };
  const engine = new Engine(x, null, { pollMs: 5 });
  const scheduler = new ActionScheduler({ executor: x, lanes: new Lanes() });
  const rt = { engine, run: (fn, opts) => scheduler.run(fn, opts), endTurn: (apps) => scheduler.endTurn(apps), log: () => {} };

  const emitted = [["k1", "AppA"], ["k2", "AppA"], ["k3", "AppA"], ["b1", "AppB"], ["k4", "AppA"]];
  let turn = 0;
  const brain = {
    async turn({ onToolCall }) {
      turn++;
      if (turn === 1) {
        for (const [key, app] of emitted) onToolCall(call(key, "press_key", { app, key }));
        return { text: "", ms: 3, firstTokenMs: 1 };
      }
      return { text: "Done.", ms: 3, firstTokenMs: 1 };
    },
    close() {},
  };
  const events = [];
  const run = new AgentRun({ id: "pacing-1", instruction: "press keys in two apps", brain, rt, emit: (ev) => events.push(ev), verify: false });
  const result = await run.start();

  assert.equal(result.ok, true);
  assert.equal(result.turns, 2);
  assert.equal(result.tool_calls, emitted.length);
  assert.equal(maxActive.get("AppA"), 1, "calls on one app never overlap inside a turn");
  assert.equal(maxActive.get("AppB"), 1);
  const appAKeys = keyLog.filter((l) => l.includes(":AppA:")).map((l) => l.split(":")[2]);
  assert.deepEqual(appAKeys, ["k1", "k1", "k2", "k2", "k3", "k3", "k4", "k4"], "AppA calls run serially in emitted order");
  assert.ok(keyLog.indexOf("start:AppB:b1") < keyLog.indexOf("end:AppA:k4"), "AppB runs concurrently with the AppA sequence");
  assert.deepEqual(resets, [["AppA"], ["AppB"]], "one reset per touched app at end of turn, no reset per intermediate call");
  const done = events.filter((e) => e.type === "tool" && e.state === "done");
  assert.equal(done.length, emitted.length);
  assert.ok(events.every((e) => e.type !== "status" || e.state !== "done" || e.message === undefined));
});

test("QA-PACING-2: planBatches partitions mixed steps without loss or reordering and blocks unsafe batches", () => {
  const steps = [
    { key: "Tab" }, { key: "Tab" }, { type: "hello" },
    { click: 1 }, { click: 2 }, { click: 3 },
    { click: [10, 20] }, // blind coordinate click
    { key: "Enter" }, // destructive key
    { open_app: "Notepad" },
    { click: 5, modifiers: ["shift"] }, // modifier click
    { click: 6, button: "right" },
    { key: "a" }, { key: "b" }, { key: "c" }, { key: "d" }, { key: "e" }, { key: "f" }, { key: "g" },
  ];
  const batches = planBatches(steps);
  assert.deepEqual(batches.flat(), steps, "every step appears exactly once, in the original order");
  assert.equal(batches.flat().length, steps.length);
  for (const batch of batches) {
    assert.ok(batch.length > 0);
    const targetedClicks = batch.filter((s) => s.click != null && !Array.isArray(s.click) && !s.modifiers && s.button !== "right").length;
    assert.ok(targetedClicks <= MAX_BATCH_CLICKS, `batch has ${targetedClicks} targeted clicks`);
    if (batch.length > 1) {
      assert.deepEqual(batch.map(batchBlockReason).filter(Boolean), [], "a batch containing a blocker is never merged with other steps");
      assert.ok(batch.length <= MAX_BATCH_INPUT, "input-only batches respect MAX_BATCH_INPUT");
    }
  }
  // Pure keyboard entry batches up to MAX_BATCH_INPUT, then starts a new batch (no step dropped).
  const keys = Array.from({ length: MAX_BATCH_INPUT + 3 }, (_, i) => ({ key: `k${i}` }));
  const keyBatches = planBatches(keys);
  assert.deepEqual(keyBatches.map((b) => b.length), [MAX_BATCH_INPUT, 3]);
  assert.deepEqual(keyBatches.flat(), keys);
  // Blockers are always singleton batches.
  for (const blocker of [{ click: [10, 20] }, { key: "Enter" }, { open_app: "Notepad" }, { click: 5, modifiers: ["shift"] }, { click: 6, button: "right" }]) {
    const groups = planBatches([{ key: "Tab" }, blocker, { key: "Tab" }]);
    assert.deepEqual(groups, [[{ key: "Tab" }], [blocker], [{ key: "Tab" }]], JSON.stringify(blocker));
  }
  assert.equal(batches.filter((b) => b.length === 1 && batchBlockReason(b[0]) !== "").length, 5, "five blockers stay alone");
});
