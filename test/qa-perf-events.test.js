// QA cross-module regression: RunManager + AgentRun + RunLog must always close a run with one
// `final` followed by one terminal `status` (done/error/stopped), even after steering, planner
// failure or repeated NOT DONE verdicts. Offline: in-process fake brain and FakeExecutor.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RunManager } from "../src/agent/runs.js";
import { Engine } from "../src/engine.js";
import { FakeExecutor } from "./fake-llm.js";

const PROVIDER = { name: "fake", baseUrl: "http://127.0.0.1:9/v1", model: "m" };
const TERMINAL = new Set(["done", "error", "stopped"]);
const call = (id, name, args) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });

function manager(brain, rtExtra = {}) {
  const cfg = { provider: PROVIDER, providers: [PROVIDER], agent: {}, logDir: mkdtempSync(join(tmpdir(), "qa-perf-events-")) };
  const rt = { cfg, log: () => {}, engine: new Engine(new FakeExecutor(), null, { pollMs: 5 }), run: (fn) => fn(), ...rtExtra };
  return new RunManager(rt, { planner: () => brain, memory: () => null });
}

function collect(runs) {
  const events = [];
  runs.subscribe((ev) => events.push(ev));
  return events;
}

function assertClosedRun(events, run, expected) {
  const mine = events.filter((e) => e.run_id === run.id);
  assert.ok(mine.length >= 3, "a run publishes at least planning, final and a terminal status");
  assert.equal(mine[0].type, "status");
  assert.equal(mine[0].state, "planning", "HUD activity starts in planning");

  const finals = mine.filter((e) => e.type === "final");
  assert.equal(finals.length, 1, "exactly one final event per run");
  assert.equal(typeof finals[0].ok, "boolean");
  assert.equal(typeof finals[0].ms, "number");

  const terminals = mine.filter((e) => e.type === "status" && TERMINAL.has(e.state));
  assert.equal(terminals.length, 1, "exactly one terminal status per run");
  assert.equal(terminals[0].state, expected, "terminal status is done/error/stopped as expected");

  const last = mine.at(-1);
  assert.equal(last.type, "status");
  assert.equal(last.state, expected, "the terminal status is the last event for the run (never left planning)");
  assert.equal(mine.at(-2).type, "final", "final is emitted immediately before its terminal status");
  assert.equal(mine.at(-2).run_id, run.id);

  // Every published event is addressable by run id and numbered monotonically for SSE resume.
  assert.ok(mine.every((e) => typeof e.run_id === "string" && e.run_id.length > 0), "no event loses its run_id");
  assert.ok(mine.every((e, i) => typeof e.t === "number" && (i === 0 || e.t >= mine[i - 1].t)));
  const seqs = events.map((e) => e.seq);
  assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b), "SSE sequence numbers are strictly increasing");
  assert.equal(new Set(seqs).size, seqs.length, "no duplicate SSE sequence numbers");
  return mine;
}

test("QA-EVENTS-1: a successful multi-tool run emits one final and one terminal status last", async () => {
  let n = 0;
  const brain = {
    async turn({ onToolCall }) {
      n++;
      if (n === 1) { onToolCall(call("k1", "press_key", { app: "Calc", key: "Tab" })); return { text: "", ms: 3, firstTokenMs: 1 }; }
      if (n === 2) { onToolCall(call("o1", "observe", { app: "Calc", screenshot: false })); return { text: "", ms: 3, firstTokenMs: 1 }; }
      return { text: "Done.", ms: 3, firstTokenMs: 1 };
    },
    close() {},
  };
  const runs = manager(brain);
  const events = collect(runs);
  const run = runs.start("press Tab in Calc and check the window");
  const result = await run.done;
  await run.closed;

  assert.equal(result.ok, true);
  assert.equal(result.turns, 3);
  assert.equal(result.tool_calls, 2);
  const mine = assertClosedRun(events, run, "done");
  const statuses = mine.filter((e) => e.type === "status").map((e) => e.state);
  assert.equal(statuses.at(-1), "done");
  assert.ok(statuses.includes("acting"), "tool execution is visible as acting");
  assert.equal(mine.filter((e) => e.type === "tool" && e.state === "started").length, 2);
  assert.equal(mine.filter((e) => e.type === "tool" && e.state === "done").length, 2);
  assert.ok(mine.filter((e) => e.type === "tool" && e.state === "started").every((e) => typeof e.name === "string"));
});

test("QA-EVENTS-2: repeated NOT DONE verdicts still end the run with final + error status (never planning)", async () => {
  let n = 0;
  const brain = {
    async turn({ messages, onToolCall }) {
      n++;
      // The blind verdict request has a system message and one user message made of content parts.
      const isJudge = messages?.length === 2 && Array.isArray(messages[1]?.content);
      if (isJudge) return { text: "NOT DONE: the window still does not show the change", ms: 3, firstTokenMs: 1 };
      if (n === 1) { onToolCall(call("k1", "press_key", { app: "Calc", key: "Tab" })); return { text: "", ms: 3, firstTokenMs: 1 }; }
      return { text: "Done.", ms: 3, firstTokenMs: 1 };
    },
    close() {},
  };
  const runs = manager(brain, { judge: true });
  const events = collect(runs);
  const run = runs.start("press Tab in Calc and check the window");
  const result = await run.done;
  await run.closed;

  assert.equal(result.ok, false);
  assert.equal(result.state, "error");
  const mine = assertClosedRun(events, run, "error");
  const final = mine.find((e) => e.type === "final");
  assert.equal(final.ok, false);
  assert.match(final.text, /Not done:/i);
  // The HUD-visible replay must be complete for a client that subscribes after the run finished.
  const replay = [];
  runs.subscribe((e) => replay.push(e));
  assert.deepEqual(replay.filter((e) => e.run_id === run.id).map((e) => e.seq), mine.map((e) => e.seq), "late subscriber replay matches the live stream");
  assert.equal(replay.filter((e) => e.run_id === run.id && e.type === "final").length, 1);
  assert.equal(replay.filter((e) => e.run_id === run.id && e.type === "status" && TERMINAL.has(e.state)).length, 1);
});

test("QA-EVENTS-3: a planner failure and a user stop each produce a single terminal state", async () => {
  const failing = { turn: async () => { throw new Error("boom"); }, close() {} };
  {
    const runs = manager(failing);
    const events = collect(runs);
    const run = runs.start("fail this run");
    const result = await run.done;
    await run.closed;
    assert.equal(result.ok, false);
    assert.equal(result.state, "error");
    assertClosedRun(events, run, "error");
  }
  {
    const waiting = {
      turn: ({ signal }) => new Promise((_, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
      }),
      close() {},
    };
    const runs = manager(waiting);
    const events = collect(runs);
    const run = runs.start("wait forever");
    const t0 = Date.now();
    setTimeout(() => runs.stop(run.id), 20);
    const result = await run.done;
    await run.closed;
    assert.equal(result.ok, false);
    assert.equal(result.state, "stopped");
    assert.ok(Date.now() - t0 < 1500, "stop settles promptly");
    assertClosedRun(events, run, "stopped");
  }
  // A repeated finish() call is idempotent: no second final or terminal status.
  {
    const runs = manager({ turn: async () => ({ text: "Done.", ms: 1 }), close() {} });
    const events = collect(runs);
    const run = runs.start("finish once");
    await run.done;
    await run.closed;
    const again = run.finish(false, "Error: late", "error", "late");
    assert.equal(again, run.result, "finish returns the first result");
    await new Promise((ok) => setTimeout(ok, 10));
    const mine = events.filter((e) => e.run_id === run.id);
    assert.equal(mine.filter((e) => e.type === "final").length, 1, "late finish never emits a second final");
    assert.equal(mine.filter((e) => e.type === "status" && TERMINAL.has(e.state)).length, 1, "late finish never emits a second terminal status");
  }
});

test("QA-EVENTS-4: steering emits steered once, interrupts the turn and still closes with final + terminal status", async () => {
  let n = 0;
  const brain = {
    turn({ signal }) {
      n++;
      if (n === 1) return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
      return Promise.resolve({ text: "NOT DONE: stopped testing", ms: 3, firstTokenMs: 1 });
    },
    close() {},
  };
  const runs = manager(brain);
  const events = collect(runs);
  const run = runs.start("press Tab in Calc");
  await new Promise((ok) => setTimeout(ok, 15));
  runs.steer(run.id, "never mind, do something else");
  const result = await run.done;
  await run.closed;

  assert.equal(result.ok, false);
  const mine = assertClosedRun(events, run, "error");
  const steered = mine.filter((e) => e.type === "status" && e.message === "steered");
  assert.equal(steered.length, 1, "one steered status per steer()");
  const turns = mine.filter((e) => e.type === "turn");
  assert.equal(turns.length, 2, "the aborted turn and the steered replan are both recorded");
  assert.equal(turns[0].interrupted, true);
  assert.equal(turns[1].interrupted, false);
  const steerIndex = mine.indexOf(steered[0]);
  assert.equal(mine[steerIndex + 1].type, "turn", "the interrupted turn settles before planning the next one");
  assert.ok(mine.slice(steerIndex + 1).every((e) => e.type !== "status" || e.state !== "acting" || e.message !== "press_key"), "no action from before the steer runs after it");
});
