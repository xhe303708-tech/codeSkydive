// Deterministic offline tests for the agent-run fast path: immediate planning status,
// concurrent preflight/screen, run timing milestones, cached preflight, non-blocking glide,
// and the speculative verdict request that overlaps the planner's next turn.
import { test } from "node:test";
import assert from "node:assert/strict";
import { AgentRun } from "../src/agent/loop.js";
import { preflightFor } from "../src/agent/preflight.js";
import { approachOnly, preGlideBeforeClick } from "../src/action-speed.js";
import { Verifier } from "../src/agent/verify.js";
import { Engine } from "../src/engine.js";
import { FakeExecutor } from "./fake-llm.js";
import { tc } from "./fake-brain.js";

const tick = (ms = 0) => new Promise((ok) => setTimeout(ok, ms));
const deferred = () => { let resolve; const promise = new Promise((ok) => { resolve = ok; }); return { promise, resolve }; };
async function until(fn, ms = 1000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return true; await tick(10); }
  return !!(await fn());
}

test("planning is emitted at once and the screen description overlaps preflight", async () => {
  const events = [], logs = [];
  let screenCalled = false, preflightSawScreen = false;
  const run = new AgentRun({
    id: "r-plan-fast", instruction: "hello",
    brain: { turn: async () => ({ text: "Hello!", toolCalls: [], ms: 1, firstTokenMs: 2, sentMs: 2 }) },
    rt: { log: (m) => logs.push(m) }, emit: (e) => events.push(e),
    screen: async () => { screenCalled = true; return ""; },
    preflight: async () => { await Promise.resolve(); preflightSawScreen = screenCalled; return { ok: true }; },
  });
  const p = run.start();
  assert.equal(events[0]?.type, "status");
  assert.equal(events[0]?.state, "planning", "HUD feedback is emitted synchronously before any awaited I/O");
  const res = await p;
  assert.equal(preflightSawScreen, true, "screen() was already started while preflight was waiting");
  assert.equal(res.ok, true);
  assert.equal(res.text, "Hello!");
  assert.equal(typeof res.timings.status_ms, "number");
  assert.equal(typeof res.timings.first_token_ms, "number");
  assert.ok(logs.some((l) => /agent r-plan-fast timing status=\d+ms first_token=\d+ms/.test(l)));
  const final = events.find((e) => e.type === "final");
  assert.deepEqual(final.timings, res.timings);
});

test("preflight failure still emits planning first and never calls the planner", async () => {
  let brainCalled = 0;
  const events = [];
  const run = new AgentRun({
    id: "r-pf-fail", instruction: "hello",
    brain: { turn: async () => { brainCalled++; return { text: "no", toolCalls: [], ms: 1 }; } },
    rt: {}, emit: (e) => events.push(e),
    preflight: async () => ({ ok: false, code: "not_ready", message: "helper is not ready" }),
  });
  const res = await run.start();
  assert.equal(brainCalled, 0);
  assert.equal(res.code, "not_ready");
  assert.equal(events[0]?.type, "status");
  assert.equal(events[0]?.state, "planning");
});

test("a successful preflight is cached per helper client for a short window; failures are not", async () => {
  let calls = 0;
  const client = { call: async () => { calls++; return { interactive: true, integrity: "medium" }; } };
  const check = preflightFor({ engine: { x: { client } } }, false, "win32");
  assert.deepEqual(await check(), { ok: true });
  assert.deepEqual(await check(), { ok: true });
  assert.equal(calls, 1, "the second run reused the cached readiness");

  let badCalls = 0, down = true;
  const flaky = { call: async () => { badCalls++; if (down) throw new Error("helper starting"); return { interactive: true, integrity: "medium" }; } };
  const checkFlaky = preflightFor({ engine: { x: { client: flaky } } }, false, "win32");
  assert.equal((await checkFlaky()).ok, false);
  down = false;
  assert.deepEqual(await checkFlaky(), { ok: true });
  assert.equal(badCalls, 2, "a failed check is never cached");
});

test("approachOnly records the target without sleeping, and preGlideBeforeClick supports { wait: false }", async () => {
  const engine = { lastPoints: new Map() };
  const plan = approachOnly(engine, "App", [100, 100]);
  assert.equal(plan.waitMs, 0);
  assert.ok(plan.ms >= 100, "visual duration is still reported for the cursor animation");
  assert.deepEqual(engine.lastPoints.get("App"), [100, 100]);
  const t0 = Date.now();
  await preGlideBeforeClick(engine, "App", [900, 500], undefined, { wait: false });
  assert.ok(Date.now() - t0 < 80, "no glide sleep on the fast path");
  assert.deepEqual(engine.lastPoints.get("App"), [900, 500]);
});

test("a prefetched verdict reuses its look + judge call, and discard rolls the speculation back", async () => {
  const tools = [{ function: { name: "observe" } }];
  const v = new Verifier();
  v.note([{ call: tc("c", "type_text", { app: "A", text: "x" }), app: "A", state: "before", text: "ok" }]);
  const looked = [], events = [];
  let judgeCalls = 0;
  const brain = { concurrentJudge: true, turn: async (req) => { judgeCalls++; assert.ok(!req.tools, "judge request sends no tool schemas"); return { text: "DONE" }; } };
  const judge = { brain, said: ["change it"], emit: (e) => events.push(e), look: async (app) => { looked.push(app); return { state: "after" }; } };
  const spec = v.prefetch(judge);
  assert.ok(spec);
  const out = await spec.promise;
  assert.equal(out.apps[0], "A");
  assert.deepEqual(looked, ["A"]);
  assert.equal(judgeCalls, 1);
  assert.equal(v.unchecked.size, 0, "the prefetched look observed the changed app");
  assert.equal(events.length, 0, "the verdict event waits until review consumes it");
  assert.equal(await v.review(tools, judge, "done"), null);
  assert.equal(judgeCalls, 1, "review reused the prefetched verdict instead of calling the judge again");
  assert.deepEqual(events.map((e) => e.done), [true]);

  // Discarding before review restores counters and observations for the normal path.
  const w = new Verifier();
  w.note([{ call: tc("c", "type_text", { app: "B", text: "y" }), app: "B", state: "before", text: "ok" }]);
  const gate = deferred();
  const slowJudge = { brain: { concurrentJudge: true, turn: async () => { await gate.promise; return { text: "NOT DONE: x" }; } }, said: ["x"], look: async () => ({ state: "after" }) };
  const pending = w.prefetch(slowJudge);
  assert.ok(pending);
  assert.equal(await until(() => w.unchecked.size === 0), true);
  w.discardPrefetch();
  assert.equal(w.prefetched, null);
  assert.equal(w.asks, 0);
  assert.equal(w.unchecked.size, 1);
  assert.equal(w.states.get("b").now.state, "before");
  gate.resolve();
  await pending.promise;
  assert.equal(w.verdicts, 0);
});

test("a remote planner's next turn overlaps the verdict request instead of waiting for it", async () => {
  const gates = { judge: deferred(), planner2: deferred() };
  const started = new Set();
  let plannerTurns = 0;
  const brain = {
    concurrentJudge: true, name: "fake", model: "m",
    async turn(req) {
      const isJudge = req.messages?.[0]?.role === "system" && String(req.messages[0].content).startsWith("You check whether");
      if (isJudge) {
        started.add("judge");
        await gates.judge.promise;
        return { text: "DONE", ms: 1 };
      }
      plannerTurns++;
      if (plannerTurns === 1) {
        const call = tc("t1", "type_text", { app: "Calculator", text: "42" });
        req.onToolCall?.(call); // ChatBrain streams each complete call to the loop
        return { text: "", toolCalls: [call], ms: 1, firstTokenMs: 1, sentMs: 1 };
      }
      if (plannerTurns === 2) {
        started.add("planner2");
        await gates.planner2.promise;
        return { text: "Done: 42.", toolCalls: [], ms: 1, firstTokenMs: 1, sentMs: 1 };
      }
      throw new Error(`unexpected planner turn ${plannerTurns}`);
    },
    close() {},
  };
  const events = [];
  const rt = { run: (fn) => fn(), engine: new Engine(new FakeExecutor(), null, { pollMs: 20 }), log() {} };
  const run = new AgentRun({ id: "r-prefetch", instruction: "type 42", brain, rt, emit: (e) => events.push(e), judge: true });
  const p = run.start();
  const both = await until(() => started.has("planner2") && started.has("judge"), 1500);
  gates.judge.resolve();
  gates.planner2.resolve();
  const res = await p;
  assert.equal(both, true, `judge and planner turn 2 must be in flight together (started: ${[...started].join(",")})`);
  assert.equal(res.ok, true);
  assert.equal(res.text, "Done: 42.");
  assert.equal(plannerTurns, 2);
  assert.deepEqual(events.filter((e) => e.type === "verdict").map((e) => e.done), [true]);
});
