import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveStep } from "../src/step.js";

const AX = "0 window Calculator\n\t17 button Description: 5, ID: Five";

function executor(over = {}) {
  const calls = { windowFrame: 0, elementCentre: 0, lastWindow: 0 };
  return {
    calls,
    windowFrame: async () => { calls.windowFrame++; return { x: 100, y: 200, width: 400, height: 300 }; },
    elementCentre: async () => { calls.elementCentre++; return { point: [55, 66], label: "5" }; },
    lastWindow: () => { calls.lastWindow++; return { x: 100, y: 200, width: 400, height: 300 }; },
    lastSize: () => ({ width: 400, height: 300 }),
    ...over,
  };
}

test("an element's own centre still carries the operated window for the CUA pointer", async () => {
  const x = executor();
  const ev = await resolveStep(x, AX, { app: "Calculator", action: "click", point: null, size: null, label: "element 17" });
  assert.deepEqual(ev.point, [55, 66]);
  assert.equal(ev.label, "5");
  assert.deepEqual(ev.window_frame, { x: 100, y: 200, width: 400, height: 300 });
  assert.equal(x.calls.elementCentre, 1);
  assert.equal(x.calls.windowFrame, 0);
  assert.equal(x.calls.lastWindow, 1);
});

test("an element's centre fetches the window frame when no screenshot frame is cached", async () => {
  const x = executor({ lastWindow: () => null });
  const ev = await resolveStep(x, AX, { app: "Calculator", action: "click", point: null, size: null, label: "element 17" });
  assert.deepEqual(ev.point, [55, 66]);
  assert.deepEqual(ev.window_frame, { x: 100, y: 200, width: 400, height: 300 });
  assert.equal(x.calls.windowFrame, 1);
});

test("a frame-pixel target uses the cached window of the last screenshot", async () => {
  const x = executor();
  const ev = await resolveStep(x, AX, { app: "Calculator", action: "click", point: [50, 60], size: { width: 400, height: 300 }, label: "click" });
  assert.deepEqual(ev.point, [150, 260]);
  assert.deepEqual(ev.window_frame, { x: 100, y: 200, width: 400, height: 300 });
  assert.equal(x.calls.windowFrame, 0);
  assert.equal(x.calls.lastWindow, 1);
});

test("the native executor's captured-window map is used without a separate lastWindow method", async () => {
  const x = executor({ lastWindow: undefined, windows: new Map([["Calculator", { x: 100, y: 200, width: 400, height: 300 }]]) });
  const ev = await resolveStep(x, AX, { app: "Calculator", action: "click", point: [50, 60], size: { width: 400, height: 300 }, label: "click" });
  assert.deepEqual(ev.point, [150, 260]);
  assert.equal(x.calls.windowFrame, 0);
});

test("a keyboard step with no pointer target still places the virtual cursor on the app window", async () => {
  const x = executor({ lastWindow: () => null });
  const ev = await resolveStep(x, AX, { app: "Calculator", action: "type", point: null, size: null, label: "hello" });
  assert.equal(x.calls.windowFrame, 1);
  assert.deepEqual(ev.window_frame, { x: 100, y: 200, width: 400, height: 300 });
  assert.deepEqual(ev.point, [300, 350]);
});

test("a pointer step carries its HWND, frame, drag destination and click metadata for the CUA overlay", async () => {
  const x = executor({ lastWindow: () => ({ x: 100, y: 200, width: 400, height: 300, id: 4242 }) });
  const ev = await resolveStep(x, AX, {
    app: "Calculator", action: "drag", point: [50, 60], size: { width: 400, height: 300 },
    label: "drag", to: [150, 200], count: 2, hold_ms: 42,
  });
  assert.equal(ev.window, 4242);
  assert.deepEqual(ev.window_frame, { x: 100, y: 200, width: 400, height: 300 });
  assert.deepEqual(ev.to, [250, 400]);
  assert.equal(ev.count, 2);
  assert.equal(ev.hold_ms, 42);
});
