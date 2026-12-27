// Offline integration: Cua objects over NativeExecutor and the JSON-lines fake helper. Every
// input uses background mode so no authorization/approval or real desktop input is involved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Cua } from "../src/cua/objects.js";
import { NativeExecutor } from "../src/executor/native.js";
import { fakeHelper, socketPath, PNG } from "./native-fake.js";

test("Cua window observe/inputs send explicit window, pid, size, capture id and opId to the helper", async () => {
  const path = socketPath();
  let frameNo = 0;
  const h = await fakeHelper(path, {
    resolve: () => ({ app: "calc", name: "Calculator", pid: 501, window: 77, running: true }),
    window: (req) => ({
      x: 0, y: 0, width: 320, height: 200,
      windowId: 77, // the helper always answers with its main window
      pid: 501, title: "Calc",
    }),
    frame: (req) => {
      frameNo++;
      return {
        png: PNG.toString("base64"), width: 320, height: 200, scale: 1,
        capture_id: `cap-${frameNo}`,
        window: { id: req.window ?? 77, x: 0, y: 0, width: 320, height: 200 },
        marks: [{ id: 3, label: "Save", name: "Save", center: [20, 20], bbox: [10, 10, 20, 20], source: "uia" }],
      };
    },
    ax: () => ({ text: '0 window Calc\n7 button Description: Save, ID: save1' }),
    click: () => ({ effect: "unknown" }),
    type: () => ({}),
    key: () => ({}),
    drag: () => ({}),
    scroll: () => ({}),
  });
  const x = new NativeExecutor({ socket: path, timeoutMs: 3000, launchWaitMs: 2000 }, () => {},
    { verify: null, cdp: null });
  try {
    const cua = new Cua(x, { owner: "native" });
    const app = await cua.app("Calculator");
    assert.equal(app.name, "calc");
    assert.equal(app.pid, 501);
    assert.equal(app.windowId, 77);
    const win = await app.window(77);
    const snap = await win.observe({ annotate: { som: true, max_marks: 10 } });
    assert.equal(snap.id, "cap-1");

    const clickRes = await win.click(snap.element("Save"), { input: "background" });
    const typeRes = await win.type("hi", { input: "background" });
    const keyRes = await win.key("ctrl+a", { input: "background" });
    const dragRes = await win.drag([5, 5], [25, 30], { input: "background" });
    const scrollRes = await win.scroll([10, 15], "down", 1, { input: "background" });
    assert.deepEqual([snap.opId, clickRes.opId, typeRes.opId, keyRes.opId, dragRes.opId, scrollRes.opId],
      ["native:3", "native:4", "native:5", "native:6", "native:7", "native:8"]);

    const reqs = (op) => h.seen.filter((r) => r.op === op);
    const winReq = reqs("window").find((r) => r.window === 77);
    assert.equal(winReq.app, "calc");
    assert.equal(winReq.pid, 501);
    assert.equal(winReq.opId, "native:2");

    const frameReq = reqs("frame")[0];
    assert.equal(frameReq.app, "calc");
    assert.equal(frameReq.window, 77);
    assert.equal(frameReq.pid, 501);
    assert.equal(frameReq.opId, "native:3");
    const axReq = reqs("ax")[0];
    assert.equal(axReq.app, "calc");
    assert.equal(axReq.full, true);
    assert.equal(axReq.window, 77);
    assert.equal(axReq.pid, 501);
    assert.equal(axReq.opId, "native:3");

    const clickReq = reqs("click")[0];
    assert.equal(clickReq.app, "calc");
    assert.equal(clickReq.mark, 3);
    assert.equal(clickReq.capture_id, "cap-1");
    assert.equal(clickReq.window, 77);
    assert.equal(clickReq.pid, 501);
    assert.deepEqual(clickReq.size, { width: 320, height: 200 });
    assert.equal(clickReq.opId, "native:4");
    assert.equal(clickReq.route, "background");

    for (const [op, expected, opId] of [
      ["type", { text: "hi" }, "native:5"],
      ["key", { key: "ctrl+a" }, "native:6"],
      ["drag", { from: [5, 5], to: [25, 30] }, "native:7"],
      ["scroll", { target: [10, 15], direction: "down", pages: 1 }, "native:8"],
    ]) {
      const req = reqs(op)[0];
      assert.equal(req.app, "calc");
      assert.equal(req.window, 77);
      assert.equal(req.pid, 501);
      assert.deepEqual(req.size, { width: 320, height: 200 });
      assert.equal(req.capture_id, "cap-1");
      assert.equal(req.opId, opId);
      assert.equal(req.route, "background");
      for (const [k, v] of Object.entries(expected)) assert.deepEqual(req[k], v);
    }

    // The Windows helper's window reply falls back to main when 999 is not owned; the explicit
    // request must fail rather than hand out a handle to window 77.
    await assert.rejects(app.window(999), (e) => e.code === "window-not-found");
    assert.equal(win.handle, 77);

    // A second observation invalidates cap-1 and a stale mark click never reaches the helper.
    const oldEl = snap.element("Save");
    await win.observe({ annotate: { som: true, max_marks: 10 } });
    const count = reqs("click").length;
    await assert.rejects(win.click(oldEl, { input: "background" }),
      (e) => e.code === "stale-snapshot");
    assert.equal(reqs("click").length, count);
    assert.equal(x.client.channels?.has("native"), true,
      "Cua operations must run on the NativeClient channel for their owner");
    assert.equal(x.client.channels.get("native").owner, "native");
  } finally {
    await x.close();
    await h.close();
  }
});
