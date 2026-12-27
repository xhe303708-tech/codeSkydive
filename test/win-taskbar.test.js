// The Windows taskbar is a system surface owned by explorer, not an app people can find by process
// name. These contracts make it a first-class target: native AX/frame/click resolve to Shell_TrayWnd,
// buttons activate through UIA Invoke, and the CUA cursor stops using the 80px-minimum DSH renderer
// for the 48px taskbar.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
const apps = read("native-win/src/win/apps.rs");
const resolve = read("native-win/src/win/resolve.rs");
const geom = read("native-win/src/win/geom.rs");
const router = read("native-win/src/win/router_input.rs");
const mouse = read("native-win/src/input/mouse.rs");
const tools = read("src/agent/tools.js");
const target = read("app-win/src/codeSkydive.Win/Companion/CuaTargetResolver.cs");
const companion = read("app-win/src/codeSkydive.Win/Companion/CursorCompanion.cs");

test("the native helper resolves the taskbar aliases to the real Shell_TrayWnd", () => {
  assert.match(apps, /pub\(crate\) fn is_taskbar_query/);
  assert.match(apps, /"任务栏" \| "任務欄" \| "工作列"/);
  assert.match(apps, /"shell_traywnd"/);
  assert.match(apps, /pub\(crate\) fn taskbar_app\(\)/);
  assert.match(apps, /geom::taskbar\(\)/);
  assert.match(apps, /image: "taskbar\.exe"\.into\(\)/);
  assert.match(apps, /pub fn resolve\(raw: &str\)[\s\S]*if is_taskbar_query\(raw\)/);
  assert.match(resolve, /if apps::is_taskbar_query\(trimmed\)/);
  assert.match(resolve, /return "Taskbar"\.into\(\)/);
});

test("taskbar buttons activate through a real shell click that is not restored away", () => {
  assert.match(geom, /pub fn is_taskbar_window\(h: HWND\)/);
  assert.match(geom, /Shell_TrayWnd/);
  assert.match(geom, /Shell_SecondaryTrayWnd/);
  assert.match(router, /let taskbar_click = op == "click" && app\.hwnd\.is_some_and\(geom::is_taskbar_window\)/);
  assert.match(router, /route = "taskbar"\.into\(\);/);
  assert.match(router, /matches!\(route, "auto" \| "physical" \| "taskbar"\)/);
  assert.match(router, /"taskbar" => self\.taskbar_click\(win, sx, sy, &button, count\)/);
  assert.match(router, /input::physical_click_taskbar\(win, sx, sy, button, count, 22, &\[\]\)/);
  assert.match(mouse, /pub fn physical_click_taskbar\(/);
  assert.match(mouse, /press_ready_impl\(win, sx, sy, !taskbar\)\?/);
  assert.match(mouse, /if require_foreground \{/);
});

test("the planner knows the taskbar alias on Windows", () => {
  assert.match(tools, /use 任务栏 \(Taskbar\) for the Windows taskbar itself/);
  assert.match(tools, /On Windows the taskbar is the app 任务栏/);
});

test("the virtual cursor allows the taskbar through the same DSH animator", () => {
  assert.doesNotMatch(target, /"Progman" or "WorkerW" or "Shell_TrayWnd"/);
  assert.match(target, /if \(className\.ToString\(\) is "Progman" or "WorkerW"\) return false;/);
  assert.doesNotMatch(companion, /frame\.Width < 80 \|\| frame\.Height < 80/);
});
