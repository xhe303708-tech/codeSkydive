// SOTA §4 offline metrics tests: 2x2 contact-sheet quadrant correctness, nearest-rank percentile
// math, zero-LLM local grounding labels, efficiency aggregates, and abort-guard busy/Esc/jump cases
// on synthetic readers. No real mouse, keyboard, helper or network.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { tryImport, tmpStateDir } from "./win-test-helpers.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const LIB = (f) => `../scripts/win-overhaul/lib/${f}`;

let tile, evidence, guard;

before(async () => {
  tile = await tryImport(LIB("png-tile.mjs"), import.meta);
  evidence = await tryImport(LIB("bench-evidence.mjs"), import.meta);
  guard = await tryImport(LIB("abort-guard.mjs"), import.meta);
});

function solidPng(r, g, b) {
  const data = Buffer.alloc(4 * 4 * 4, 255);
  for (let i = 0; i < 16; i++) { data[i * 4] = r; data[i * 4 + 1] = g; data[i * 4 + 2] = b; }
  return tile.encodePng({ width: 4, height: 4, data });
}

test("2x2 contact sheet: TL/TR/BL/BR quadrant colors preserved", () => {
  const red = solidPng(220, 30, 30), green = solidPng(30, 200, 60),
    blue = solidPng(40, 80, 230), yellow = solidPng(230, 210, 40);
  const sheet = tile.decodePng(tile.tile2x2([red, green, blue, yellow]));
  assert.equal(sheet.width, 8); assert.equal(sheet.height, 8);
  const px = (x, y) => { const d = (y * 8 + x) * 4; return [sheet.data[d], sheet.data[d + 1], sheet.data[d + 2]]; };
  assert.deepEqual(px(2, 2), [220, 30, 30]);
  assert.deepEqual(px(6, 2), [30, 200, 60]);
  assert.deepEqual(px(2, 6), [40, 80, 230]);
  assert.deepEqual(px(6, 6), [230, 210, 40]);
});

test("percentile: nearest-rank p50/p95 on 1..100", () => {
  const arr = Array.from({ length: 100 }, (_, i) => i + 1);
  assert.equal(evidence.percentile(arr, 50), 50);
  assert.equal(evidence.percentile(arr, 95), 95);
  assert.equal(evidence.percentile(arr, 100), 100);
});

test("local-som report: zero LLM calls/task and local grounding label", () => {
  const tmp = tmpStateDir();
  const run = evidence.openRun({ benchName: "sota", stateDir: tmp.dir, groundingMode: "local-som-mark" });
  for (let i = 0; i < 5; i++) run.recordTask({ ok: true, firstTry: true, zeroRetry: true, finalPass: true, ms: 120 });
  const rep = run.finalize();
  assert.equal(rep.llmCalls, 0);
  assert.equal(rep.llmCallsPerTask, 0);
  assert.equal(rep.groundingMode, "local-som-mark");
  tmp.cleanup();
});

test("efficiency aggregates: task/step/localExec p50/p95 from known arrays", () => {
  const tmp = tmpStateDir();
  const run = evidence.openRun({ benchName: "eff", stateDir: tmp.dir });
  for (let i = 0; i < 10; i++) {
    run.recordTask({ ok: true, firstTry: true, zeroRetry: true, finalPass: true, ms: 100 + i * 10 });
    run.recordAction({ op: "click", ms: 10 + i, localExecMs: 10 + i, modelMs: 0 });
  }
  const rep = run.finalize();
  assert.ok(rep.taskMsP50 >= 100 && rep.taskMsP50 <= 190);
  assert.ok(rep.stepMsP95 >= rep.stepMsP50);
  assert.equal(rep.modelMsP50, 0);
  assert.ok(rep.localExecMsP50 >= rep.localExecMsP50 && rep.localExecMsP95 >= rep.localExecMsP50);
  tmp.cleanup();
});

function reader(state) {
  return { escPressed: () => state.esc, cursorPos: () => ({ x: state.x, y: state.y }), close() {} };
}

test("abort guard: test-driven move near commanded point does not abort", () => {
  const g = guard.createAbortGuard({ reader: reader({ esc: false, x: 110, y: 100 }) });
  g.setCommandedPoint({ x: 100, y: 100 });
  assert.equal(g.check().aborted, false);
  g.close();
});

test("abort guard: busy 800px drag does NOT abort; Esc still aborts during busy", () => {
  const g = guard.createAbortGuard({ reader: reader({ esc: false, x: 900, y: 100 }) });
  g.beginAction();
  assert.equal(g.check().aborted, false, "busy cursor jump must not abort");
  g.endAction();

  const g2 = guard.createAbortGuard({ reader: reader({ esc: true, x: 0, y: 0 }) });
  g2.beginAction();
  const res = g2.check();
  assert.equal(res.aborted, true);
  assert.equal(res.reason, "user-escape");
  g2.close();
});

test("abort guard: after endAction a 300px external jump aborts; immediate Esc aborts", () => {
  const state = { esc: false, x: 100, y: 100 };
  const mkReader = () => ({ escPressed: () => state.esc,
    cursorPos: () => ({ x: state.x, y: state.y }), close() {} });
  const jump = guard.createAbortGuard({ reader: mkReader() });
  jump.beginAction(); jump.endAction(); // baseline at (100,100)
  state.x = 400; // external 300px jump after the action ended
  const res = jump.check();
  assert.equal(res.aborted, true);
  assert.equal(res.reason, "user-mouse-interrupt");
  jump.close();

  const g3 = guard.createAbortGuard({ reader: reader({ esc: true, x: 0, y: 0 }) });
  g3.setCommandedPoint({ x: 100, y: 100 });
  const res3 = g3.check();
  assert.equal(res3.aborted, true);
  assert.equal(res3.reason, "user-escape");
  g3.close();
});
