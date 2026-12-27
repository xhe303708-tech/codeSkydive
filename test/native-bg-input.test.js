import { test } from "node:test";
import assert from "node:assert/strict";
import { NativeExecutor } from "../src/executor/native.js";
import { runWithInputContext } from "../src/executor/input-context.js";
import { fakeHelper, socketPath } from "./native-fake.js";

const make = (path) => new NativeExecutor({ socket: path, timeoutMs: 2000, launchWaitMs: 2000 }, () => {}, { verify: null, canvasClick: null });
// Explicit system-input approval for the physical-first typing assertions below.
const approved = (fn) => runWithInputContext({ authorize: async () => ({ allow: true }) }, fn);

test("type/key prefer physical delivery when user is idle, background when busy; drag prefers background", async () => {
  const prev = process.env.CODESKYDIVE_LEGACY_FOCUS;
  delete process.env.CODESKYDIVE_LEGACY_FOCUS;
  const path = socketPath();
  let busy = false;
  const h = await fakeHelper(path, {
    idle_state: () => ({ busy, idle_ms: busy ? 0 : 5000 }),
    type: (req) => { if (req.route === "background") return { via: "wm_char" }; return {}; },
    key: (req) => { if (req.route === "background" && req.key === "enter") throw new Error("needs-focus: XAML ignores"); return { pressed: 1 }; },
    drag: () => ({}),
  });
  const x = make(path);
  try {
    assert.equal(await approved(() => x.type("A", "hi")), "ok");
    assert.equal(await approved(() => x.key("A", "enter", 1)), "ok");
    assert.equal(await approved(() => x.drag("A", [1, 2], [3, 4])), "ok");
    // While the user is actively typing, type/key switch to background route (no keyboard steal).
    busy = true;
    await new Promise((r) => setTimeout(r, 220)); // outlive physicalAllowed's 200 ms cache
    assert.equal(await approved(() => x.type("A", "bg")), "ok");
    assert.equal(await approved(() => x.key("A", "b", 1)), "ok");
    const strip = (r) => { const { id, app, ...rest } = r; return rest; };
    const reqs = h.seen.filter((r) => ["type", "key", "drag"].includes(r.op)).map(strip);
    assert.deepEqual(reqs, [
      { op: "type", text: "hi" },
      { op: "key", key: "enter" },
      { op: "drag", from: [1, 2], to: [3, 4], route: "background" },
      { op: "type", text: "bg", route: "background" },
      { op: "key", key: "b", route: "background" },
    ]);
    process.env.CODESKYDIVE_LEGACY_FOCUS = "1";
    await approved(() => x.type("A", "legacy"));
    assert.deepEqual(strip(h.seen.at(-1)), { op: "type", text: "legacy" });
  } finally {
    if (prev === undefined) delete process.env.CODESKYDIVE_LEGACY_FOCUS; else process.env.CODESKYDIVE_LEGACY_FOCUS = prev;
    await x.close();
    await h.close();
  }
});
