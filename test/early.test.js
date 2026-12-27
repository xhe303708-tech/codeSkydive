import { test } from "node:test";
import assert from "node:assert/strict";
import { EarlyActions, leadApp, lastIntent } from "../src/agent/early.js";
import { withContext } from "../src/agent/thread.js";
import { ackCursor, closeCursorClient, openCursorClient } from "../src/agent/cursor-gate.js";

const none = () => null;

test("the lead clause of a take names the app to open early", () => {
  const app = (t, os = "darwin", installed = none) => leadApp(t, os, installed)?.app ?? null;
  assert.equal(app("打开相册，删除重复的照片"), "Photos");
  assert.equal(app("打开相册"), "Photos");
  assert.equal(app("打开相册删除重复"), "Photos"); // a streaming partial has no punctuation yet
  assert.equal(app("请帮我打开备忘录"), "Notes");
  assert.equal(app("Open Notes and write a reminder"), "Notes");
  assert.equal(app("open photos"), "Photos");
  assert.equal(app("打开 Pinterest，搜索室内设计"), null); // no app of that name
  assert.equal(app("打开 Pinterest，搜索", "darwin", (n) => (n.toLowerCase() === "pinterest" ? "Pinterest" : null)), "Pinterest");
  assert.equal(app("打开 Mars 的设置页面"), null);
  assert.equal(app("我等下打开相册看看"), null); // not said to the agent as a command
  assert.equal(app("删除重复的照片"), null);
  assert.equal(app("打开相"), null);
  assert.equal(app("打开记事本", "win32"), "Notepad");
  assert.equal(app("打开相册", "win32"), "Photos");
});

test("a take that takes its words back keeps only what follows", () => {
  assert.equal(lastIntent("打开相册，不对，打开备忘录"), "打开备忘录");
  assert.equal(leadApp("打开相册，不对，打开备忘录", "darwin", none).app, "Notes");
  assert.equal(leadApp("打开相册，算了", "darwin", none), null);
  assert.equal(leadApp("打开备忘录，把字体改成红色", "darwin", none).app, "Notes"); // 改成 is not a retraction
});

function fakeRuntime({ running = [] } = {}) {
  const calls = [];
  const rt = {
    log: () => {},
    run: (fn) => fn(),
    engine: {
      x: { client: { call: async (_op, { app }) => ({ pid: running.includes(app) ? 1 : 0 }) }, ax: async () => "" },
      plan: async (plan) => { calls.push(["quit", plan.app]); return { ok: true }; },
    },
  };
  return { rt, calls };
}

test("partials open the app once; a change of mind quits what was opened and opens the new one", async () => {
  const { rt, calls } = fakeRuntime();
  let t = 0;
  const early = new EarlyActions(rt, { os: "darwin", installed: none, launch: async (app) => calls.push(["open", app]), now: () => t });
  assert.equal(await early.heard("a", "打开"), null);
  assert.deepEqual(await early.heard("a", "打开相册"), { app: "Photos" });
  assert.deepEqual(await early.heard("a", "打开相册，删除"), { app: "Photos" });
  assert.deepEqual(calls, [["open", "Photos"]]);
  assert.deepEqual(await early.heard("a", "打开相册，不对，打开备忘录"), { app: "Notes" });
  assert.deepEqual(calls, [["open", "Photos"], ["quit", "Photos"], ["open", "Notes"]]);
  // The intent check passes the take without a model; the run is told and claims the action.
  assert.ok(early.matching("打开备忘录，写一条提醒"));
  const context = early.into("打开备忘录，写一条提醒", { app_name: "Finder" });
  assert.equal(context.early, "Notes");
  assert.match(withContext("打开备忘录，写一条提醒", context), /Already done while the user was speaking: Notes was opened/);
  assert.equal(early.matching("打开备忘录"), null);
  t += 1;
});

test("an app that was already running is never quit, and a dropped take undoes its action", async () => {
  const { rt, calls } = fakeRuntime({ running: ["Photos"] });
  const early = new EarlyActions(rt, { os: "darwin", installed: none, launch: async (app) => calls.push(["open", app]) });
  await early.heard("b", "打开相册");
  await early.undo("b", "dropped");
  assert.deepEqual(calls, [["open", "Photos"]]);
  await early.heard("c", "打开备忘录");
  await early.undo("c", "dropped");
  assert.deepEqual(calls.slice(1), [["open", "Notes"], ["quit", "Notes"]]);
  assert.equal(early.matching("打开备忘录"), null);
});

test("old actions are not claimed by a later run", async () => {
  const { rt } = fakeRuntime();
  let t = 0;
  const early = new EarlyActions(rt, { os: "darwin", installed: none, launch: async () => {}, now: () => t });
  await early.heard("d", "打开计算器");
  t = 61_000;
  assert.equal(early.matching("打开计算器"), null);
});

test("a desktop click launches the shortcut file once and records that a desktop target opened", async () => {
  const launches = [];
  const steps = [];
  let axCalls = 0;
  const rt = {
    log: () => {},
    run: (fn) => fn(),
    onStep: (event) => steps.push(event),
    engine: {
      x: {
        client: { call: async (op) => (op === "pid" ? { pid: 0 } : { window: 7 }) },
        ax: async () => { axCalls++; return ""; },
      },
      plan: async () => ({ ok: true }),
    },
  };
  const path = "C:\\Users\\Public\\Desktop\\完美世界竞技平台.lnk";
  const early = new EarlyActions(rt, {
    os: "win32", now: () => 0, launch: async (target) => { launches.push(target); },
    installed: () => ({ app: "完美世界竞技平台", label: "完美世界竞技平台", path, desktop: true }),
    icon: async () => ({ name: "完美世界竞技平台", x: 266, y: 275, window: 66086, frame: { x: 0, y: 0, width: 1920, height: 1080 } }),
  });
  const text = "点击我桌面上的完美世界竞技平台";
  assert.deepEqual(await early.heard("desk", text), { app: "完美世界竞技平台" });
  assert.deepEqual(launches, [path], "the .lnk is launched, not a bare image name");
  assert.equal(steps[0].action, "click");
  assert.deepEqual(steps[0].point, [266, 275]);
  assert.equal(steps[0].window, 66086);
  assert.equal(axCalls, 1, "the visible window is read after the non-launching resolve probe");
  const context = early.into(text, {});
  assert.equal(context.early, "完美世界竞技平台");
  assert.equal(context.earlyDesktop, true);
  assert.equal(context.earlyVisible, true);
  assert.deepEqual(context.earlyIcon, { name: "完美世界竞技平台", x: 266, y: 275, window: 66086, frame: { x: 0, y: 0, width: 1920, height: 1080 } });
});

test("a desktop icon launch waits for the HUD's cursor acknowledgement", async () => {
  openCursorClient();
  try {
    const steps = [];
    let launched = false;
    const rt = {
      log: () => {},
      run: (fn) => fn(),
      onStep: (event) => steps.push(event),
      engine: {
        x: {
          client: { call: async (op) => (op === "pid" ? { pid: 0 } : { window: 7 }) },
          ax: async () => "",
        },
      },
    };
    const early = new EarlyActions(rt, {
      os: "win32", now: () => 0,
      launch: async () => { launched = true; },
      installed: () => ({ app: "完美世界竞技平台", label: "完美世界竞技平台", path: "C:\\Users\\Public\\Desktop\\完美世界竞技平台.lnk", desktop: true }),
      icon: async () => ({ name: "完美世界竞技平台", x: 266, y: 275, window: 66086, frame: { x: 0, y: 0, width: 1920, height: 1080 } }),
    });
    let done = false;
    const pending = early.heard("gated", "点击我桌面上的完美世界竞技平台").then(() => { done = true; });
    await new Promise((ok) => setTimeout(ok, 10));
    assert.equal(launched, false, "the shortcut waits behind the pointer animation");
    assert.equal(typeof steps[0].cursor_id, "string");
    assert.equal(ackCursor(steps[0].cursor_id), true);
    await pending;
    assert.equal(done, true);
    assert.equal(launched, true);
  } finally {
    closeCursorClient();
  }
});

test("a desktop icon launch does not wait for the opened window to appear", async () => {
  const steps = [];
  let launched = false;
  const rt = {
    log: () => {},
    run: (fn) => fn(),
    onStep: (event) => steps.push(event),
    engine: {
      x: {
        client: { call: async (op) => {
          if (op === "pid") return { pid: 0 };
          await new Promise((ok) => setTimeout(ok, 150));
          return { window: 7 };
        } },
        ax: async () => "",
      },
    },
  };
  const early = new EarlyActions(rt, {
    os: "win32", now: () => 0, launch: async () => { launched = true; },
    installed: () => ({ app: "完美世界竞技平台", label: "完美世界竞技平台", path: "C:\\Users\\Public\\Desktop\\完美世界竞技平台.lnk", desktop: true }),
    icon: async () => ({ name: "完美世界竞技平台", x: 266, y: 275, window: 66086, frame: { x: 0, y: 0, width: 1920, height: 1080 } }),
  });
  const t0 = Date.now();
  assert.deepEqual(await early.heard("fast", "点击桌面的完美世界竞技平台"), { app: "完美世界竞技平台" });
  assert.ok(Date.now() - t0 < 100, "the launch does not wait for the window probe");
  assert.equal(launched, true);
  assert.equal(steps[0].action, "click");
});
