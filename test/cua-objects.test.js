// Offline tests for explicit CUA app/window/snapshot handles. No real desktop or helper process.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Cua, CuaApp, CuaWindow, CuaSnapshot, createCua } from "../src/cua/objects.js";

const PNG = Buffer.from([137, 80, 78, 71, 1, 2, 3, 4]);
const isStale = (e) => e?.code === "stale-snapshot" && e?.name === "stale-snapshot";
const isWindowError = (e) => e?.code === "window-not-found" && e?.name === "window-not-found";

function makeFake() {
  const calls = [];
  const dumps = new Map();
  const observations = new Map();
  const owned = new Set([101, 202]);
  const fake = {
    calls,
    dumps,
    owned,
    throwWindow: new Set([303]),
    observeWindowOverride: null,
    resolverWindow: 101,
    async resolveApp(name) {
      calls.push({ kind: "resolveApp", name });
      return { app: "calc", name: "Calculator", pid: 4242, window: fake.resolverWindow, running: true };
    },
    async op(op, args) {
      calls.push({ kind: "op", op, args });
      if (op === "window") {
        if (fake.throwWindow.has(args.window)) throw new Error("no such window");
        const id = args.window != null ? Number(args.window) : 101;
        if (args.window != null && owned.has(id)) return { x: 1, y: 2, width: 800, height: 600, windowId: id, pid: 4242 };
        return { x: 1, y: 2, width: 800, height: 600, windowId: 101 };
      }
      if (op === "ax") {
        const text = args.window === 202
          ? '0 window Two, ID: two\n5 button Description: Cancel, ID: cancel2'
          : '0 window One, ID: one\n7 button Description: Save, ID: save1';
        return { text, capture_id: `ax-${args.window}` };
      }
      if (op === "resolve") return fake.resolveApp(args.app);
      throw new Error(`unexpected op ${op}`);
    },
    async observeFrame(app, opts) {
      calls.push({ kind: "observeFrame", app, opts });
      const n = (observations.get(opts.window) ?? 0) + 1;
      observations.set(opts.window, n);
      const seenWindow = fake.observeWindowOverride ?? opts.window;
      const marks = seenWindow === 202 ? [] : [{
        id: seenWindow * 10 + n, label: "Save", name: "Save", center: [20 + n, 30], bbox: [10, 20, 20, 30],
      }];
      return {
        png: PNG,
        token: {
          id: `cap-${seenWindow}-${n}`, app: "calc", hwnd: seenWindow, window: { id: seenWindow },
          width: 800, height: 600, marks,
        },
      };
    },
    async click(...args) { calls.push({ kind: "click", args }); return { effect: "unknown" }; },
    async type(...args) { calls.push({ kind: "type", args }); return "ok"; },
    async key(...args) { calls.push({ kind: "key", args }); return "ok"; },
    async drag(...args) { calls.push({ kind: "drag", args }); return "ok"; },
    async scroll(...args) { calls.push({ kind: "scroll", args }); return "ok"; },
  };
  return fake;
}

test("app/window handles resolve canonically and verify the explicit window with pid", async () => {
  const executor = makeFake();
  const cua = createCua(executor, { owner: "tester" });
  assert.ok(cua instanceof Cua);
  assert.equal(cua.owner, "tester");
  const app = await cua.app("Calculator");
  assert.ok(app instanceof CuaApp);
  assert.equal(app.name, "calc");
  assert.equal(app.image, "calc");
  assert.equal(app.pid, 4242);
  assert.equal(app.windowId, 101);
  assert.equal(app.opId, "tester:1");
  assert.deepEqual(executor.calls[0], { kind: "resolveApp", name: "Calculator" });

  const win = await app.window(101);
  assert.ok(win instanceof CuaWindow);
  assert.equal(win.windowId, 101);
  assert.equal(win.hwnd, 101);
  assert.equal(win.handle, 101);
  assert.equal(win.pid, 4242);
  assert.equal(win.app, app);
  assert.equal(win.opId, "tester:2");
  const check = executor.calls.find((c) => c.kind === "op" && c.op === "window");
  assert.equal(check.args.app, "calc");
  assert.equal(check.args.window, 101);
  assert.equal(check.args.pid, 4242);
  assert.equal(check.args.opId, "tester:2");

  // A helper fallback to the main window (101) must not satisfy an explicit request for 999.
  await assert.rejects(app.window(999), isWindowError);
  // A helper error for an explicit window is surfaced, never replaced by mainWindow.
  await assert.rejects(app.window(303), (e) => isWindowError(e) && /303/.test(e.message));
});

test("observe pins frame and AX to the explicit window, stores dumps, and reads marks or AX", async () => {
  const executor = makeFake();
  const cua = createCua(executor, { owner: "tester" });
  const app = await cua.app("Calculator");
  const win = await app.window(101);
  const snap = await win.observe({ maxWidth: 640, full: false });
  assert.ok(snap instanceof CuaSnapshot);
  assert.equal(snap.id, "cap-101-1");
  assert.equal(snap.captureId, "cap-101-1");
  assert.equal(snap.window, 101);
  assert.equal(snap.generation, 1);
  assert.equal(snap.image, PNG);
  assert.equal(snap.application, app);
  assert.equal(snap.token.hwnd, 101);
  assert.equal(snap.token.width, 800);
  assert.equal(snap.opId, "tester:3");
  assert.equal(win.snapshot, snap);
  assert.equal(snap.isCurrent, true);
  assert.equal(snap.elements.length, 1);
  const frame = executor.calls.find((c) => c.kind === "observeFrame");
  assert.equal(frame.app, "calc");
  assert.equal(frame.opts.window, 101);
  assert.equal(frame.opts.pid, 4242);
  assert.equal(frame.opts.maxWidth, 640);
  assert.equal(frame.opts.opId, "tester:3");
  const ax = executor.calls.find((c) => c.kind === "op" && c.op === "ax");
  assert.deepEqual(ax.args, { app: "calc", full: false, window: 101, pid: 4242, opId: "tester:3" });
  assert.match(executor.dumps.get("calc"), /window One/);

  const el = snap.element("Save");
  assert.equal(el.mark, 1011);
  assert.equal(el.snapshot, snap);
  assert.equal(snap.element(1011), el);
  assert.equal(snap.element(el), el);

  // Without SoM marks the snapshot falls back to parsed AX lines.
  const win2 = await app.window(202);
  const snap2 = await win2.observe();
  assert.equal(snap2.app, app);
  const axEl = snap2.element("Cancel");
  assert.equal(axEl.kind, "ax");
  assert.equal(axEl.index, 5);
  assert.equal(snap2.element(5), axEl);
  assert.equal(snap2.element("5"), axEl);
  assert.equal(snap2.window, 202);
  assert.equal(snap2.isCurrent, true);
  assert.equal(snap.isCurrent, true, "observing another window leaves this window's snapshot current");
});

test("a new observation invalidates prior snapshots and stale targets never reach the executor", async () => {
  const executor = makeFake();
  const cua = createCua(executor, { owner: "tester" });
  const app = await cua.app("Calculator");
  const win = await app.window(101);
  const oldSnap = await win.observe();
  const oldEl = oldSnap.element("Save");
  const oldMark = oldEl.mark;
  const fresh = await win.observe();
  assert.equal(fresh.generation, 2);
  assert.equal(fresh.isCurrent, true);
  assert.equal(oldSnap.isCurrent, false);
  assert.equal(oldEl.snapshot, oldSnap);

  assert.throws(() => oldSnap.element("Save"), isStale);
  assert.throws(() => oldEl.snapshot.assertCurrent(), isStale);
  const inputCalls = () => executor.calls.filter((c) => ["click", "type", "key", "drag", "scroll"].includes(c.kind)).length;
  const before = inputCalls();
  await assert.rejects(win.click(oldEl), isStale);
  await assert.rejects(win.click({ element: oldEl }), isStale);
  await assert.rejects(win.click(oldMark), (e) => e.code === "stale-snapshot" || e.code === "element-not-found");
  await assert.rejects(win.click({ mark: oldMark }), isStale);
  await assert.rejects(win.scroll(oldEl), isStale);
  await assert.rejects(win.scroll({ mark: oldMark }), isStale);
  await assert.rejects(win.drag(oldEl, [1, 2]), isStale);
  await assert.rejects(win.click(oldSnap), isStale);
  assert.equal(inputCalls(), before, "stale inputs must be rejected before executor dispatch");
  assert.equal(win.snapshot, fresh);
});

test("cross-window snapshots and elements are rejected before dispatch", async () => {
  const executor = makeFake();
  const cua = createCua(executor, { owner: "tester" });
  const app = await cua.app("Calculator");
  const win1 = await app.window(101);
  const win2 = await app.window(202);
  const snap1 = await win1.observe();
  const snap2 = await win2.observe();
  const el1 = snap1.element("Save");
  const el2 = snap2.element("Cancel");
  const before = executor.calls.filter((c) => ["click", "scroll", "drag"].includes(c.kind)).length;

  await assert.rejects(win1.click(el2), isStale);
  await assert.rejects(win1.click({ element: el2 }), isStale);
  await assert.rejects(win2.scroll(el1), isStale);
  await assert.rejects(win2.click(snap1), isStale);
  await assert.rejects(win1.drag([1, 2], el2), isStale);
  assert.equal(executor.calls.filter((c) => ["click", "scroll", "drag"].includes(c.kind)).length, before);
  assert.equal(snap1.isCurrent, true);
  assert.equal(snap2.isCurrent, true);
});

test("an observation whose helper reply names another window is refused without installing it", async () => {
  const executor = makeFake();
  const cua = new Cua(executor, { owner: "tester" });
  const app = await cua.app("Calculator");
  const win = await app.window(202);
  const first = await win.observe();
  executor.observeWindowOverride = 101;
  const axBefore = executor.calls.filter((c) => c.kind === "op" && c.op === "ax").length;
  await assert.rejects(win.observe(), isWindowError);
  assert.equal(win.snapshot, null, "the previous snapshot stays invalid after a failed observation");
  assert.equal(first.isCurrent, false);
  assert.equal(executor.calls.filter((c) => c.kind === "op" && c.op === "ax").length, axBefore,
    "wrong-window frame is refused before the AX request");
  await assert.rejects(win.click([1, 2]), isStale);
});

test("mainWindow uses helper data when resolve did not include a window id; default owner is cua", async () => {
  const executor = makeFake();
  executor.resolverWindow = null;
  const cua = createCua(executor);
  const app = await cua.app("Calculator");
  assert.equal(app.windowId, null);
  const win = await app.mainWindow();
  assert.equal(win.handle, 101);
  assert.equal(win.opId, "cua:2");
  assert.equal(executor.calls.at(-1).args.window, undefined);
});

