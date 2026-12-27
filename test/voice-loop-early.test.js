// Deterministic offline tests for early voice opens: filler-tolerant lead detection, the
// pure-open predicate, and the no-model EarlyOnlyRun for "打开浏览器" style commands.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EarlyActions, leadApp, openOnlyApp } from "../src/agent/early.js";
import { openDoneText } from "../src/agent/fast-open.js";
import { RunManager } from "../src/agent/runs.js";
import { ScriptBrain } from "./fake-brain.js";

const none = () => null;

test("leadApp ignores leading filler interjections but not random leading words", () => {
  assert.equal(leadApp("嗯，打开浏览器", "win32", none)?.app, "msedge");
  assert.equal(leadApp("um, open Notepad", "win32", none)?.app, "Notepad");
  assert.equal(leadApp("请帮我打开相册", "darwin", none)?.app, "Photos");
  assert.equal(leadApp("太棒了，打开浏览器", "win32", none), null);
  assert.equal(leadApp("我刚才打开了浏览器", "win32", none), null);
});

test("openOnlyApp accepts only a pure open command, never a trailing task or URL request", () => {
  assert.equal(openOnlyApp("打开浏览器", "win32", none)?.app, "msedge");
  assert.equal(openOnlyApp("嗯，打开浏览器吧", "win32", none)?.app, "msedge");
  assert.equal(openOnlyApp("open Notepad", "win32", none)?.app, "Notepad");
  assert.equal(openOnlyApp("open Notepad please", "win32", none)?.app, "Notepad");
  assert.equal(openOnlyApp("打开浏览器并且打开四三九九", "win32", none), null);
  assert.equal(openOnlyApp("打开记事本并输入你好", "win32", none), null);
  assert.equal(openOnlyApp("open Notepad and type hello", "win32", none), null);
  assert.equal(openOnlyApp("打开浏览器，搜索天气", "win32", none), null);
});

test("desktop click phrasing resolves its shortcut and only a pure click takes the no-model path", () => {
  const desktop = (name) => name.includes("完美世界")
    ? { app: "完美世界竞技平台", label: "完美世界竞技平台", path: "C:\\Users\\Public\\Desktop\\完美世界竞技平台.lnk", desktop: true }
    : null;
  const click = "呃现在我需要你点击我桌面上的完美世界进行平台";
  assert.equal(leadApp(click, "win32", desktop)?.app, "完美世界竞技平台");
  assert.equal(leadApp(click, "win32", desktop)?.launchPath, "C:\\Users\\Public\\Desktop\\完美世界竞技平台.lnk");
  assert.equal(openOnlyApp(click, "win32", desktop)?.app, "完美世界竞技平台");
  assert.equal(leadApp("请帮我点击一下桌面上的完美世界竞技平台图标", "win32", desktop)?.app, "完美世界竞技平台");
  assert.equal(leadApp("在桌面上点击完美世界竞技平台", "win32", desktop)?.app, "完美世界竞技平台");
  assert.equal(openOnlyApp("点击我桌面上的完美世界竞技平台然后打开设置", "win32", desktop), null);
  assert.equal(leadApp("点击蓝色按钮", "win32", desktop), null);
  assert.equal(openOnlyApp("点击蓝色按钮", "win32", desktop), null);
  assert.equal(leadApp("点击设置页面中的保存按钮", "win32", desktop), null);
  assert.equal(leadApp("点击计算器里的 5", "win32", desktop), null);
  assert.equal(leadApp("click the Notepad icon on my desktop", "win32", (n) => n === "Notepad" ? "Notepad" : null)?.app, "Notepad");
  const exact = (name) => ({ 夸克: { app: "Quark", label: "夸克", path: "C:\\Users\\u\\Desktop\\夸克.lnk", desktop: true },
    计算器: { app: "Calculator", label: "计算器", path: "C:\\Users\\u\\Desktop\\计算器.lnk", desktop: true } })[name] ?? null;
  assert.equal(leadApp("点击夸克", "win32", exact)?.app, "Quark");
  assert.equal(openOnlyApp("点击夸克", "win32", exact)?.app, "Quark");
  assert.equal(leadApp("点击计算器里的 5", "win32", exact), null, "an exact desktop label does not make a UI phrase an app target");
  // "页面/屏幕" is how the user describes the desktop; it counts only for an exact desktop shortcut.
  const leigod = (name) => name.includes("雷神加速器")
    ? { app: "leigod_launcher", label: "雷神加速器", path: "C:\\Users\\u\\Desktop\\雷神加速器.lnk", desktop: true } : null;
  const heard = "我现在需要你点击页面的雷神加速器";
  assert.equal(leadApp(heard, "win32", leigod)?.app, "leigod_launcher");
  assert.equal(leadApp(heard, "win32", leigod)?.desktop, true);
  assert.equal(openOnlyApp(heard, "win32", leigod)?.app, "leigod_launcher");
  assert.equal(leadApp("点击页面上的雷神加速器图标", "win32", leigod)?.desktop, true);
  assert.equal(leadApp("点击页面上的保存按钮", "win32", leigod), null);
});

test("openDoneText follows the user's language", () => {
  assert.equal(openDoneText("打开浏览器", "浏览器"), "已打开 浏览器。");
  assert.equal(openDoneText("open Notepad", "Notepad"), "Opened Notepad.");
  assert.equal(openDoneText("open Notepad", "记事本"), "Opened 记事本.");
});

function fakeRuntime({ running = [] } = {}) {
  const calls = [];
  const rt = {
    log: () => {},
    run: (fn) => fn(),
    engine: {
      x: { client: { call: async (_op, { app }) => ({ pid: running.includes(app) ? 1 : 0 }) }, ax: async () => "" },
      plan: async () => ({ ok: true }),
    },
  };
  return { rt, calls };
}

test("a take with a filler prefix still opens its app while the user is still speaking", async () => {
  const { rt, calls } = fakeRuntime();
  const early = new EarlyActions(rt, { os: "win32", installed: none, launch: async (app) => calls.push(["open", app]) });
  assert.deepEqual(await early.heard("t1", "嗯，打开浏览器"), { app: "msedge" });
  assert.deepEqual(calls, [["open", "msedge"]]);
  // matching/into claim it for the run as before.
  assert.ok(early.matching("嗯，打开浏览器"));
  assert.equal(early.into("嗯，打开浏览器", { app_name: "Edge" }).early, "msedge");
});

function manager(brains) {
  const provider = { name: "fake", baseUrl: "http://127.0.0.1:9/v1", model: "m" };
  const logs = [];
  const rt = { cfg: { provider, providers: [provider], agent: {}, logDir: mkdtempSync(join(tmpdir(), "osd-vle-")) }, log: (m) => logs.push(m) };
  const runs = new RunManager(rt, brains);
  runs.early.os = "win32";
  runs.early.installed = none;
  return { runs, logs };
}

test("a pure open take whose app was opened early finishes without a model turn", async () => {
  let plannerCalls = 0;
  const { runs, logs } = manager({ planner: () => { plannerCalls++; return new ScriptBrain([{ text: "unused" }]); } });
  runs.early.takes.set("t1", { app: "msedge", launched: true, at: Date.now() });
  const run = runs.start("嗯，打开浏览器", { context: { app_name: "Edge" } });
  assert.equal(run.fastOpen, true);
  const result = await run.closed;
  assert.equal(result.ok, true);
  assert.equal(result.turns, 0);
  assert.equal(result.tool_calls, 0);
  assert.equal(result.text, "已打开 浏览器。");
  assert.equal(plannerCalls, 0, "no planner model was built or called");
  await new Promise((ok) => setImmediate(ok));
  const final = runs.events.find((e) => e.run_id === run.id && e.type === "final");
  assert.equal(final?.ok, true);
  assert.equal(final?.text, "已打开 浏览器。");
  assert.ok(runs.events.some((e) => e.run_id === run.id && e.type === "status" && e.state === "done"));
  assert.ok(logs.some((l) => /agent fastopen msedge/.test(l)));
  const thread = runs.threads.current;
  assert.ok(thread.log.some((m) => m.role === "user" && m.content.includes("打开浏览器")));
  assert.ok(thread.log.some((m) => m.role === "assistant" && m.content === "已打开 浏览器。"));
});

test("an English pure open gets an English answer; a trailing task still goes to the planner with the early note", async () => {
  let plannerCalls = 0;
  const { runs } = manager({ planner: () => { plannerCalls++; return new ScriptBrain([{ text: "Planner handled the rest." }]); } });
  runs.early.takes.set("t1", { app: "Notepad", launched: true, at: Date.now() });
  const english = runs.start("open Notepad");
  assert.equal(english.fastOpen, true);
  const englishResult = await english.closed;
  assert.equal(englishResult.text, "Opened Notepad.");
  assert.equal(plannerCalls, 0);

  runs.early.takes.set("t2", { app: "msedge", launched: true, at: Date.now() });
  const trailing = runs.start("打开浏览器并且打开四三九九然后点击开始游戏", {});
  assert.equal(trailing.fastOpen, undefined, "a trailing task after a web open keeps the planner");
  assert.equal(plannerCalls, 1);
  await trailing.closed;
  assert.equal(trailing.result.text, "Planner handled the rest.");
  const user = runs.threads.current.log.find((m) => m.role === "user" && m.content.includes("四三九九"));
  assert.match(user.content, /Already done while the user was speaking: msedge was opened/);
});

test("a pure open run emits an approach and a click on the opened window for the virtual cursor", async () => {
  const { runs } = manager({ planner: () => new ScriptBrain([{ text: "unused" }]) });
  runs.rt.engine = { x: {
    windowFrame: async () => ({ x: 100, y: 50, width: 800, height: 600 }),
    op: async () => ({ x: 100, y: 50, width: 800, height: 600, windowId: 31337 }),
  } };
  runs.early.takes.set("t1", { app: "msedge", launched: true, at: Date.now() });
  const run = runs.start("打开浏览器", {});
  await run.closed;
  await new Promise((ok) => setImmediate(ok));
  const mine = runs.events.filter((e) => e.run_id === run.id);
  const approach = mine.find((e) => e.type === "approach");
  const click = mine.find((e) => e.type === "step" && e.action === "click");
  assert.deepEqual(approach?.point, [356, 74]);
  assert.deepEqual(click?.point, [356, 74]);
  assert.equal(click?.app, "msedge");
  assert.equal(approach?.window, 31337);
  assert.equal(click?.window, 31337);
  assert.deepEqual(click?.window_frame, { x: 100, y: 50, width: 800, height: 600 });
  assert.ok(mine.indexOf(approach) < mine.indexOf(click) && mine.indexOf(click) < mine.findIndex((e) => e.type === "final"));
});

test("a desktop icon run keeps the pointer on the clicked icon instead of jumping to the app window", async () => {
  const { runs } = manager({ planner: () => new ScriptBrain([{ text: "unused" }]) });
  const icon = { name: "完美世界竞技平台", x: 266, y: 275, window: 66086, frame: { x: 0, y: 0, width: 1920, height: 1080 } };
  runs.early.takes.set("t1", { app: "msedge", launched: true, at: Date.now(), desktop: true, icon });
  const run = runs.start("打开浏览器", {});
  const result = await run.closed;
  assert.equal(result.ok, true);
  await new Promise((ok) => setImmediate(ok));
  const step = runs.events.find((e) => e.run_id === run.id && e.type === "step");
  assert.equal(step?.action, "open");
  assert.deepEqual(step?.point, [266, 275]);
  assert.equal(step?.window, 66086);
  assert.equal(step?.agent_id, "desktop-open");
  assert.deepEqual(step?.window_frame, { x: 0, y: 0, width: 1920, height: 1080 });
});

test("a typed desktop shortcut click clicks its icon and finishes without a model turn", async () => {
  let plannerCalls = 0, launches = 0;
  const { runs } = manager({ planner: () => { plannerCalls++; return new ScriptBrain([{ text: "unused" }]); } });
  const icon = { name: "雷神加速器", x: 190, y: 23, window: 66086, frame: { x: 0, y: 0, width: 1920, height: 1080 } };
  runs.early.installed = (name) => name.includes("雷神加速器")
    ? { app: "leigod_launcher", label: "雷神加速器", path: "C:\\Users\\u\\Desktop\\雷神加速器.lnk", desktop: true } : null;
  runs.early.icon = async () => icon;
  runs.early.launch = async () => { launches++; await new Promise((ok) => setTimeout(ok, 20)); };
  runs.rt.run = (fn) => fn();
  const run = runs.start("我现在需要你点击页面的雷神加速器", {});
  assert.equal(run.fastOpen, true);
  const result = await run.closed;
  await new Promise((ok) => setImmediate(ok));
  assert.equal(plannerCalls, 0, "the planner is never built for a desktop shortcut click");
  assert.equal(launches, 1, "the shortcut file is launched once");
  assert.equal(result.ok, true);
  assert.equal(result.text, "已打开 雷神加速器。");
  const click = runs.events.find((e) => e.type === "step" && e.action === "click" && e.agent_id === "desktop-open");
  assert.deepEqual(click?.point, [190, 23]);
  assert.equal(click?.window, 66086);
  const mine = runs.events.filter((e) => e.run_id === run.id);
  assert.ok(mine.findIndex((e) => e.type === "step" && e.action === "open") < mine.findIndex((e) => e.type === "final"));
  assert.ok(runs.events.indexOf(click) < runs.events.indexOf(mine.find((e) => e.type === "final")));
});
