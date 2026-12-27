import test from "node:test";
import assert from "node:assert/strict";
import {
  ANNOTATION_KINDS, MAX_ANNOTATIONS, AnnotationStore, getAnnotations, isClearAnnotationsIntent, wantsAnnotate,
  buildAnnotation, annotateScreen, clearAnnotationsTool, startAnnotationClearRun,
} from "../src/agent/annotations.js";
import { releaseHeldInputs } from "../src/executor/release-inputs.js";

test("clear-annotation intent matches official 'clear it' and Chinese voice phrases without false positives", () => {
  const yes = [
    "clear it", "Clear it!", "clear them", "clear the marks", "remove the annotations", "erase the drawings",
    "清除标记", "清除屏幕上的标记", "把屏幕上的标记擦掉", "把圈清了", "擦掉批注", "清除标记和便签", "把画的都删掉",
  ];
  for (const s of yes) assert.ok(isClearAnnotationsIntent(s), `should match: ${s}`);

  const no = [
    "", "清除表格里的标记", "清除单元格批注", "remove marks from the document", "clear the file", "请帮我把这个任务清除",
    "打开设置然后清除标记", "把图纸上的标注清除一下然后导出PDF文件".slice(0, 30), "在Word里清除批注",
  ];
  for (const s of no) assert.equal(isClearAnnotationsIntent(s), false, `should NOT match: ${s}`);
});

test("annotate intent covers 'show me where' / '指给我看' guidance phrasing", () => {
  assert.ok(wantsAnnotate([{ role: "user", content: "指给我看怎么改图表类型" }]));
  assert.ok(wantsAnnotate([{ role: "user", content: "Can you show me where to change the chart type?" }]));
  assert.ok(!wantsAnnotate([{ role: "user", content: "帮我点击保存按钮" }]));
});

test("AnnotationStore persists upsert/remove/clear via SSE and keeps items until explicitly removed", async () => {
  const events = [];
  const store = new AnnotationStore({ emit: (ev) => events.push(ev), os: "win32" });
  const p1 = await store.add({ kind: "pointer", x: 500, y: 300, label: "保存" });
  assert.ok(!p1.error && p1.item.id && p1.item.kind === "pointer");
  const n1 = await store.add({ kind: "note", text: "点这里打开导出菜单", x: 620, y: 280 });
  assert.equal(n1.item.text, "点这里打开导出菜单");
  assert.equal(n1.item.label, "", "note with only text should not duplicate text into label");
  const box = await store.add({ kind: "box", x: 400, y: 200, size: 50 });
  assert.ok(box.item.strokes.some((s) => s.length >= 4), "box emits stroke polylines");

  assert.equal(store.list().length, 3);
  assert.equal(store.clear(n1.item.id), 1);
  assert.equal(store.list().length, 2);
  assert.equal(store.clear("nonexistent"), 0);

  // Updating an existing id moves it in place without creating a duplicate entry.
  const upd = await store.add({ id: p1.item.id, kind: "pointer", x: 510, y: 310, label: "保存(新)" });
  assert.equal(upd.item.id, p1.item.id);
  assert.equal(store.list().length, 2);

  const removedAll = store.clear();
  assert.equal(removedAll, 2);
  assert.equal(store.list().length, 0);
  const types = events.map((e) => `${e.type}:${e.op}`);
  assert.ok(types.includes("annotation:upsert") && types.includes("annotation:remove") && types.includes("annotation:clear"));
});

test("annotation validation bounds coordinates, rejects empty notes, caps at MAX_ANNOTATIONS, handles relative strokes", async () => {
  const store = new AnnotationStore({ os: "win32" });
  assert.ok((await store.add({ kind: "note", x: 10, y: 10 })).error, "note without text rejected");
  assert.ok((await store.add({ kind: "bogus", x: 10, y: 10 })).error);
  const rel = buildAnnotation({ kind: "freehand", x: 100, y: 200, relative: true, strokes: [[[0, 0], [10, 20], ["bad", 1], [5, 5]]] }, [100, 200], "win32");
  assert.deepEqual(rel.item.strokes, [[[100, 200], [110, 220], [105, 205]]]);
  for (let i = 0; i < MAX_ANNOTATIONS + 5; i++) await store.add({ kind: "ring", x: 100 + i, y: 200 });
  assert.equal(store.list().length, MAX_ANNOTATIONS);
});

test("annotateScreen and clearAnnotationsTool share rt-scoped store and broadcast over rt.onStep", async () => {
  const published = [];
  const rt = { onStep: (ev) => published.push(ev) };
  const ok = await annotateScreen({ rt, args: { kind: "pointer", x: 800, y: 600, text: "点击这里" } });
  assert.ok(ok.startsWith("ok:"), ok);
  assert.equal(getAnnotations(rt).list().length, 1);
  assert.equal(published[0].type, "annotation");
  const c = await clearAnnotationsTool({ rt, args: {} });
  assert.ok(c.startsWith("ok: cleared 1"), c);
  assert.equal(getAnnotations(rt).list().length, 0);
});

test("startAnnotationClearRun handles clear-it fast path and emits final SSE for its run_id", async () => {
  const events = [];
  const publishedRuns = new Map();
  const runs = {
    rt: { onStep: (ev) => events.push(ev) },
    runs: publishedRuns,
    threads: { current: { id: "t1", localNotes: [] } },
    publish: (ev) => events.push(ev),
  };
  getAnnotations(runs.rt).addSyncForTest?.();
  await getAnnotations(runs.rt).add({ kind: "pointer", x: 10, y: 10 });
  const ignored = startAnnotationClearRun(runs, "帮我打开记事本");
  assert.equal(ignored, null);

  const run = startAnnotationClearRun(runs, "清除屏幕上的标记");
  assert.ok(run && run.id && run.result.ok);
  assert.equal(getAnnotations(runs.rt).list().length, 0);
  await new Promise((r) => setTimeout(r, 60));
  const fin = events.find((e) => e.type === "final");
  assert.ok(fin && fin.run_id === run.id && fin.ok === true, "final SSE carries matching run_id after HTTP response window");
});

test("releaseHeldInputs calls helper release_inputs with launch:false and never throws on failure", async () => {
  let called = null;
  const rt = { engine: { x: { client: { call: async (op, params, opts) => { called = { op, params, opts }; return { released: true }; } } } } };
  const r = await releaseHeldInputs(rt);
  assert.equal(r.released, true);
  assert.equal(called.op, "release_inputs");
  assert.equal(called.opts.launch, false);

  const failing = { engine: { x: { client: { call: async () => { throw new Error("helper offline"); } } } } };
  const r2 = await releaseHeldInputs(failing);
  assert.equal(r2.released, false);
  assert.ok(r2.error.includes("helper offline"));

  assert.equal((await releaseHeldInputs({})).released, false);
});
