// Offline tests for CUA window input binding, target validation and operation metadata.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createCua } from "../src/cua/objects.js";

const PNG = Buffer.from([1, 2, 3, 4]);

function makeFake(over = {}) {
  const calls = [];
  let frames = 0;
  const fake = {
    calls,
    tokenId: "cap-1",
    axCaptureId: "ax-cap-1",
    axText: '0 window Calc, ID: win\n7 button Description: Save, ID: save1',
    marks: [{ id: 5, label: "Save", center: [100, 50], bbox: [80, 30, 40, 40] }],
    width: 640,
    height: 400,
    async resolveApp() { return { app: "calc", pid: 77, window: 55, running: true }; },
    async op(op, args) {
      calls.push({ kind: "op", op, args });
      if (op === "window") return { x: 0, y: 0, width: 640, height: 400, windowId: args.window ?? 55, pid: 77 };
      if (op === "ax") return { text: fake.axText, ...(fake.axCaptureId ? { capture_id: fake.axCaptureId } : {}) };
      throw new Error(`unexpected op ${op}`);
    },
    async observeFrame(app, opts) {
      calls.push({ kind: "observeFrame", app, opts });
      frames++;
      return {
        png: PNG,
        token: {
          id: fake.tokenId, app: "calc", hwnd: opts.window, window: { id: opts.window },
          width: fake.width, height: fake.height, marks: fake.marks,
        },
      };
    },
    async click(app, target, opts) { calls.push({ kind: "click", app, target, opts }); return { effect: "unknown" }; },
    async type(app, text, opts) { calls.push({ kind: "type", app, text, opts }); return "ok"; },
    async key(app, key, repeat, opts) {
      if (arguments.length === 3) { opts = repeat; repeat = 1; }
      calls.push({ kind: "key", app, key, repeat, opts });
      return "ok";
    },
    async drag(app, from, to, opts) { calls.push({ kind: "drag", app, from, to, opts }); return "ok"; },
    async scroll(app, target, direction, pages, opts) {
      calls.push({ kind: "scroll", app, target, direction, pages, opts });
      return "ok";
    },
    ...over,
  };
  return fake;
}

const find = (fake, kind) => fake.calls.filter((c) => c.kind === kind);
const assertBinding = (opts, snap, windowId = 55, pid = 77) => {
  assert.equal(opts.window, windowId);
  assert.equal(opts.pid, pid);
  assert.equal(opts.tokenId, snap.id);
  assert.equal(opts.captureId, snap.id);
  assert.equal(opts.token, snap.token);
  assert.equal(opts.token.hwnd, windowId);
  assert.equal(opts.token.id, snap.id);
  assert.deepEqual(opts.size, { width: 640, height: 400 });
  assert.match(opts.opId, /^ops:\d+$/);
  assert.equal(opts.snapshotId, snap.id);
  assert.equal(opts.generation, snap.generation);
};

test("window inputs carry explicit window/pid/token/capture/size and preserve input-mode options", async () => {
  const executor = makeFake();
  const cua = createCua(executor, { owner: "ops" });
  const app = await cua.app("Calculator");
  const win = await app.window(55);
  const snap = await win.observe();
  const el = snap.element("Save");
  const signal = new AbortController().signal;
  const modeOpts = { signal, input: "background", mode: "system", useSystemInput: true };
  const malicious = { ...modeOpts, window: 999, pid: 1, captureId: "evil", tokenId: "evil", size: { width: 1, height: 1 } };

  const clickRes = await win.click(el, malicious);
  const click = find(executor, "click")[0];
  assert.equal(click.app, "calc");
  assert.deepEqual(click.target, { mark: 5 });
  assertBinding(click.opts, snap);
  assert.equal(click.opts.signal, signal);
  assert.equal(click.opts.input, "background");
  assert.equal(click.opts.mode, "system");
  assert.equal(click.opts.useSystemInput, true);
  assert.equal(clickRes.opId, click.opts.opId);
  assert.equal(clickRes.operationId, click.opts.opId);
  assert.equal(clickRes.window, 55);
  assert.equal(clickRes.pid, 77);
  assert.equal(clickRes.snapshotId, snap.id);
  assert.equal(clickRes.captureId, snap.id);
  assert.equal(clickRes.dispatched, true);
  assert.equal(clickRes.effect, "unknown");

  await win.click({ element: "Save" });
  await win.click({ element: el });
  await win.click({ mark: 5 });
  await win.click([100, 50]);
  const clicks = find(executor, "click");
  assert.deepEqual(clicks.slice(1, 4).map((c) => c.target), [{ mark: 5 }, { mark: 5 }, { mark: 5 }]);
  assert.deepEqual(clicks[4].target, [100, 50]);

  const typeRes = await win.type("hello", modeOpts);
  const typed = find(executor, "type")[0];
  assert.equal(typed.app, "calc");
  assert.equal(typed.text, "hello");
  assertBinding(typed.opts, snap);
  assert.equal(typed.opts.signal, signal);
  assert.equal(typed.opts.input, "background");
  assert.equal(typeRes.opId, typed.opts.opId);

  const keyRes = await win.key("ctrl+a", { ...modeOpts, repeat: 2 });
  const keyed = find(executor, "key")[0];
  assert.equal(keyed.key, "ctrl+a");
  assert.equal(keyed.repeat, 2);
  assertBinding(keyed.opts, snap);
  assert.equal(keyed.opts.useSystemInput, true);
  assert.equal(keyRes.opId, keyed.opts.opId);

  const dragRes = await win.drag(el, [200, 150], { modifiers: ["shift"] });
  const dragged = find(executor, "drag")[0];
  assert.deepEqual(dragged.from, [100, 50]);
  assert.deepEqual(dragged.to, [200, 150]);
  assert.deepEqual(dragged.opts.modifiers, ["shift"]);
  assertBinding(dragged.opts, snap);
  assert.equal(dragRes.opId, dragged.opts.opId);

  const scrollRes = await win.scroll(el, "down", 2, modeOpts);
  const scrolled = find(executor, "scroll")[0];
  assert.deepEqual(scrolled.target, [100, 50]);
  assert.equal(scrolled.direction, "down");
  assert.equal(scrolled.pages, 2);
  assertBinding(scrolled.opts, snap);
  assert.equal(scrolled.opts.useSystemInput, true);
  assert.equal(scrollRes.opId, scrolled.opts.opId);
  assert.equal(scrollRes.mark, 5);

  const ids = [app.opId, win.opId, snap.opId, clickRes.opId, ...clicks.slice(1).map((c) => c.opts.opId),
    typeRes.opId, keyRes.opId, dragRes.opId, scrollRes.opId];
  assert.ok(ids.every((id) => /^ops:\d+$/.test(id)));
  assert.equal(new Set(ids).size, ids.length, "every operation receives a unique monotonic opId");
  assert.deepEqual(ids.slice(0, 4), ["ops:1", "ops:2", "ops:3", "ops:4"]);
});

test("AX fallback snapshots bind the AX capture id; all-missing ids get a unique local id", async () => {
  const executor = makeFake({
    tokenId: null,
    marks: [],
    axText: '0 window Calc\n17 button Description: 5, ID: Five',
    axCaptureId: "c9",
  });
  const cua = createCua(executor, { owner: "ops" });
  const win = await (await cua.app("Calculator")).mainWindow();
  const snap = await win.observe();
  assert.equal(snap.id, "c9");
  assert.equal(snap.token.id, "c9");
  const el = snap.element("5");
  assert.equal(el.kind, "ax");
  assert.equal(el.index, 17);
  await win.click(el, { input: "background" });
  await win.scroll({ element: "5" }, "up", 1);
  const click = find(executor, "click")[0];
  assert.equal(click.target, 17);
  assert.equal(click.opts.captureId, "c9");
  assert.equal(click.opts.capture_id, undefined);
  assert.equal(find(executor, "scroll")[0].target, 17);

  executor.tokenId = null;
  executor.axCaptureId = null;
  const local = await win.observe();
  assert.match(local.id, /^local:ops:\d+$/);
  assert.equal(local.window, 55);
  await win.type("x");
  assert.equal(find(executor, "type").at(-1).opts.captureId, local.id);
  assert.notEqual(local.id, snap.id);
});

test("target validation rejects missing elements, bad marks and malformed points before dispatch", async () => {
  const executor = makeFake();
  const cua = createCua(executor, { owner: "ops" });
  const win = await (await cua.app("Calculator")).mainWindow();
  const snap = await win.observe();
  const before = executor.calls.length;
  assert.throws(() => snap.element("Missing"), (e) => e.code === "element-not-found");
  await assert.rejects(win.click({ mark: 999 }), (e) => e.code === "stale-snapshot");
  await assert.rejects(win.click([1, NaN]), (e) => e.code === "invalid-args");
  await assert.rejects(win.click({ nothing: true }), (e) => e.code === "invalid-args");
  await assert.rejects(win.drag([1, 2], { mark: 999 }), (e) => e.code === "stale-snapshot");
  assert.equal(executor.calls.length, before, "invalid targets never reach the executor");
});

test("key supports both native four-argument repeat and three-argument opts fakes", async () => {
  const seen = [];
  const executor = makeFake({
    key: async (app, key, opts) => { seen.push({ app, key, repeat: 1, opts }); return "ok"; },
  });
  const cua = createCua(executor, { owner: "ops" });
  const win = await (await cua.app("Calculator")).mainWindow();
  const snap = await win.observe();
  const res = await win.key("Tab");
  assert.equal(seen.length, 1);
  assert.equal(seen[0].key, "Tab");
  assertBinding(seen[0].opts, snap);
  assert.equal(res.opId, seen[0].opts.opId);
});
