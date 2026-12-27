import test from "node:test";
import assert from "node:assert/strict";
import { Engine } from "../src/engine.js";
import { FakeExecutor } from "./fake-llm.js";
import { preGlideBeforeClick } from "../src/action-speed.js";
import { RunToolbox } from "../src/agent/run-tools.js";
import { ackCursor, closeCursorClient, openCursorClient } from "../src/agent/cursor-gate.js";

const APP = "Calculator";

test("without opt-in onApproach, click onStep contract is unchanged (exactly one click step per click)", async () => {
  const x = new FakeExecutor();
  const engine = new Engine(x, null, { pollMs: 20 });
  const events = [];
  await engine.act(APP, { click: [176, 530] }, null, { onStep: (s) => events.push(s) });
  assert.deepEqual(events.map((e) => e.action), ["click"], "legacy onStep sees exactly one click, zero approach events");
  assert.deepEqual(events[0].point, [176, 530]);
  assert.equal(x.log.filter((l) => l[0] === "click").length, 1);
});

test("with opt-in onApproach, approach is emitted without delaying the click", async () => {
  const x = new FakeExecutor();
  const engine = new Engine(x, null, { pollMs: 20 });
  const steps = [], approaches = [];
  let clickAt = 0;
  const origClick = x.click.bind(x);
  x.click = async (...args) => { clickAt = Date.now(); return origClick(...args); };

  await engine.act(APP, { click: [176, 530] }, null, {
    onStep: (s) => steps.push({ ...s, at: Date.now() }),
    onApproach: (s) => approaches.push({ ...s, at: Date.now() }),
  });

  assert.equal(steps.length, 1);
  assert.equal(steps[0].action, "click");
  assert.equal(steps[0].approach, undefined);
  assert.equal(approaches.length, 1);
  assert.equal(approaches[0].action, "approach");
  assert.equal(approaches[0].approach, true);
  assert.ok(approaches[0].at <= steps[0].at, "approach emitted at or before the click step");
  // The cursor glide is a visual hint only (DSH P1): the click must not wait 170-440 ms for it.
  assert.ok(steps[0].at - approaches[0].at < 80, `click is not delayed by the visual glide (${steps[0].at - approaches[0].at} ms)`);
  assert.ok(clickAt >= steps[0].at && clickAt - steps[0].at < 50, "click dispatched immediately after its step hint");
});

test("the click waits for its cursor step hook before the input is dispatched", async () => {
  const x = new FakeExecutor();
  const engine = new Engine(x, null, { pollMs: 20 });
  let clicked = false;
  const original = x.click.bind(x);
  x.click = async (...args) => { clicked = true; return original(...args); };
  let release;
  const gate = new Promise((ok) => { release = ok; });
  const pending = engine.act(APP, { click: [176, 530] }, null, { onStep: () => gate });
  await new Promise((ok) => setTimeout(ok, 10));
  assert.equal(clicked, false, "the pointer animation is allowed to reach the target first");
  release();
  await pending;
  assert.equal(clicked, true);
});

test("preGlideBeforeClick updates lastPoints and honours abort before clicking", async () => {
  const x = new FakeExecutor();
  const engine = new Engine(x, null, { pollMs: 20 });
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 20);
  await assert.rejects(preGlideBeforeClick(engine, APP, [100, 100], ac.signal));
  assert.deepEqual(engine.lastPoints.get(APP), [100, 100]);
});

test("RunToolbox.onStep keeps approach flag and emits type approach on SSE, distinct from type step", async () => {
  const emitted = [];
  const fakeX = {
    lastWindow: () => ({ x: 100, y: 200, width: 500, height: 400 }),
    lastSize: () => ({ width: 500, height: 400 }),
  };
  const fakeThis = {
    run: { rt: { engine: { x: fakeX } }, emit: (e) => emitted.push(e), latest: new Map() },
    agent: "Doubao",
  };
  await RunToolbox.prototype.onStep.call(fakeThis, { app: "Calc", action: "approach", point: [50, 60], size: { width: 500, height: 400 }, approach: true }, 0);
  await RunToolbox.prototype.onStep.call(fakeThis, { app: "Calc", action: "click", point: [50, 60], size: { width: 500, height: 400 } }, 0);
  assert.equal(emitted.length, 2);
  assert.equal(emitted[0].type, "approach");
  assert.equal(emitted[0].action, "approach");
  assert.equal(emitted[0].approach, true);
  assert.deepEqual(emitted[0].point, [150, 260]);
  assert.equal(emitted[1].type, "step");
  assert.equal(emitted[1].action, "click");
  assert.equal(emitted[1].approach, undefined);
  assert.deepEqual(emitted[1].point, [150, 260]);
});

test("RunToolbox.onStep holds a click until the HUD acknowledges its cursor animation", async () => {
  openCursorClient();
  try {
    const emitted = [];
    const fakeX = {
      lastWindow: () => ({ x: 100, y: 200, width: 500, height: 400 }),
      lastSize: () => ({ width: 500, height: 400 }),
    };
    const fakeThis = {
      run: { rt: { engine: { x: fakeX } }, emit: (e) => emitted.push(e), latest: new Map() },
      agent: "Doubao",
    };
    let finished = false;
    const pending = RunToolbox.prototype.onStep.call(fakeThis,
      { app: "Calc", action: "click", point: [50, 60], size: { width: 500, height: 400 } }, 0)
      .then(() => { finished = true; });
    await new Promise((ok) => setTimeout(ok, 10));
    const step = emitted.at(-1);
    assert.equal(typeof step.cursor_id, "string");
    assert.equal(finished, false, "the click waits for the pointer animation");
    assert.equal(ackCursor(step.cursor_id), true);
    await pending;
    assert.equal(finished, true);
  } finally {
    closeCursorClient();
  }
});
