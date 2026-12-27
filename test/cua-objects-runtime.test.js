// Offline tests for Runtime.cua caching/context and native frame/element window forwarding.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Runtime } from "../src/tools.js";
import { NativeExecutor } from "../src/executor/native.js";
import { currentConnectionOwner } from "../src/executor/connection-context.js";
import { fakeHelper, socketPath, PNG } from "./native-fake.js";

function contextExecutor() {
  const owners = [];
  return {
    owners,
    async resolveApp(name) {
      owners.push(["resolveApp", currentConnectionOwner(), name]);
      return { app: "calc", pid: 11, window: 22, running: true };
    },
    async op(op, args) {
      owners.push([`op:${op}`, currentConnectionOwner(), args]);
      if (op === "window") return { x: 0, y: 0, width: 200, height: 100, windowId: args.window ?? 22, pid: 11 };
      if (op === "ax") return { text: '10 button Description: OK, ID: ok' };
      throw new Error(`unexpected op ${op}`);
    },
    async observeFrame(app, opts) {
      owners.push(["observeFrame", currentConnectionOwner(), { app, opts }]);
      return {
        png: Buffer.from([1, 2, 3]),
        token: { id: "cap-ctx", hwnd: opts.window, window: { id: opts.window }, width: 200, height: 100, marks: [{ id: 1, label: "OK" }] },
      };
    },
    async click(app, target, opts) {
      owners.push(["click", currentConnectionOwner(), { app, target, opts }]);
      return "ok";
    },
  };
}

test("Runtime.cua caches one Cua per executor/owner and runs operations in that owner's context", async () => {
  const executor = contextExecutor();
  const rt = new Runtime({ pollMs: 5, provider: {} }, { executor, log: () => {}, vision: {} });
  const a = rt.cua("agent-a");
  const b = rt.cua("agent-b");
  assert.equal(a.owner, "agent-a");
  assert.equal(rt.cua("agent-a"), a);
  assert.equal(rt.cua(" agent-a "), a);
  assert.notEqual(a, b);
  assert.equal(rt.cua(), rt.cua("default"));
  assert.equal(rt.cua().owner, "default");
  assert.equal(rt.cua("   ").owner, "default");
  assert.equal(a.executor, executor);

  const app = await a.app("Calculator");
  const win = await app.mainWindow();
  const snap = await win.observe();
  const res = await win.click(snap.element("OK"));
  assert.deepEqual([app.opId, win.opId, snap.opId, res.opId], ["agent-a:1", "agent-a:2", "agent-a:3", "agent-a:4"]);
  assert.ok(executor.owners.length >= 5);
  assert.ok(executor.owners.every(([, owner]) => owner === "agent-a"),
    `all operations must observe the owner context: ${JSON.stringify(executor.owners)}`);
  // The fake above records through `owners`; inspect the click operation there.
  const clickEntry = executor.owners.find(([kind]) => kind === "click");
  assert.deepEqual(clickEntry[2].target, { mark: 1 });
  assert.equal(clickEntry[2].opts.window, 22);
  assert.equal(clickEntry[2].opts.pid, 11);
  assert.equal(clickEntry[2].opts.captureId, "cap-ctx");

  const other = contextExecutor();
  const rt2 = new Runtime({ pollMs: 5, provider: {} }, { executor: other, log: () => {}, vision: {} });
  assert.notEqual(rt2.cua("agent-a"), a);
  rt.executor = other;
  assert.notEqual(rt.cua("agent-a"), a);
  assert.equal(rt.cua("agent-a").executor, other);
});

test("native frame/element ops forward optional window, pid and opId without changing bare calls", async () => {
  const path = socketPath();
  const h = await fakeHelper(path, {
    window: (req) => ({ x: 1, y: 2, width: 300, height: 200, windowId: req.window ?? 11 }),
    element: (req) => ({ x: 55, y: 66, label: "Five" }),
    frame: (req) => ({
      png: PNG.toString("base64"), width: 320, height: 200,
      window: { id: req.window ?? 11, x: 1, y: 2, width: 320, height: 200 },
    }),
  });
  const x = new NativeExecutor({ socket: path, timeoutMs: 2000, launchWaitMs: 2000 }, () => {},
    { verify: null, cdp: null });
  try {
    assert.deepEqual(await x.windowFrame("Calc", { window: 77, pid: 4242 }), { x: 1, y: 2, width: 300, height: 200 });
    let req = h.seen.at(-1);
    assert.equal(req.op, "window");
    assert.equal(req.window, 77);
    assert.equal(req.pid, 4242);

    const centre = await x.elementCentre("Calc", { id: "Five" }, { window: 77, pid: 4242 });
    assert.deepEqual(centre.point, [55, 66]);
    req = h.seen.at(-1);
    assert.equal(req.op, "element");
    assert.equal(req.window, 77);
    assert.equal(req.pid, 4242);

    await x.observeFrame("Calc", { window: 77, pid: 4242, opId: "obs:1" });
    req = h.seen.at(-1);
    assert.equal(req.op, "frame");
    assert.equal(req.window, 77);
    assert.equal(req.pid, 4242);
    assert.equal(req.opId, "obs:1");

    await x.capture("Calc", false, undefined, undefined, undefined, { window: 88, pid: 4242 });
    req = h.seen.at(-1);
    assert.equal(req.op, "frame");
    assert.equal(req.window, 88);
    assert.equal(req.pid, 4242);

    await x.capture("Calc", { window: 89, pid: 4242 });
    req = h.seen.at(-1);
    assert.equal(req.op, "frame");
    assert.equal(req.window, 89);
    assert.equal(req.pid, 4242);

    await x.screenText("Calc", { window: 90, pid: 4242 });
    req = h.seen.at(-1);
    assert.equal(req.op, "frame");
    assert.equal(req.ocr, true);
    assert.equal(req.window, 90);
    assert.equal(req.pid, 4242);

    await x.windowFrame("Calc");
    req = h.seen.at(-1);
    assert.equal(req.op, "window");
    assert.equal("window" in req, false);
    assert.equal("pid" in req, false);
    await x.observeFrame("Calc");
    req = h.seen.at(-1);
    assert.equal(req.op, "frame");
    assert.equal("window" in req, false);
    assert.equal("pid" in req, false);
  } finally {
    await x.close();
    await h.close();
  }
});
