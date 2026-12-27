// The visible agent cursor must cover actions that have no click target (keyboard, typing) and app opens, not
// only mouse clicks. These contracts keep the virtual mouse present during an entire task.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
const step = read("src/step.js");
const runTools = read("src/agent/run-tools.js");
const companion = read("app-win/src/codeSkydive.Win/Companion/CursorCompanion.cs");
const wire = read("app-win/src/codeSkydive.Win/CommandBar/HudWindow.Wire.cs");

test("keyboard and typing steps resolve to a visible cursor on the app window", () => {
  assert.match(step, /\["key", "press_key", "type", "type_text", "open"\]/);
  assert.match(step, /const centre = \[frame\.x \+ frame\.width \/ 2, frame\.y \+ frame\.height \/ 2\]/);
  assert.match(step, /point: centre, x: centre\[0\], y: centre\[1\]/);
});

test("opening an app shows the agent cursor on its new window", () => {
  assert.match(runTools, /async openedCursor\(appName\)/);
  assert.match(runTools, /await this\.openedCursor\(appName\)/);
  assert.match(runTools, /await this\.openedCursor\(p\.open\)/);
  assert.match(runTools, /action: "open", point, x: point\[0\], y: point\[1\]/);
});

test("the DSH CUA overlay glides the pointer for non-click actions too", () => {
  assert.match(companion, /Every resolved step \(including typing and key presses\) gets the travelling pointer/);
  assert.match(companion, /return animator\.PlayAndSettle\(id, handle, x, y, "move"/);
});

test("the HUD acknowledges the cursor animation and keeps the pointer visible after a run", () => {
  assert.match(companion, /Action\? onReady = null/);
  assert.match(companion, /PlayAndSettle\(id, handle, x, y, "click", clicks, holdMs: holdMs \?\? 0, onReady: onReady\)/);
  assert.match(wire, /LastStepCursorId/);
  assert.match(wire, /Model\.AckCursorAsync\(cursorId\)/);
  assert.match(wire, /companion\.Dismiss\(id, 30\.0\)/);
});
