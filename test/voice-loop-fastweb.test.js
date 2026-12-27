// Deterministic offline tests for the local "open browser + open site/search" fast path.
// No real browser, desktop, or network call is made: the opener is injected.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fastWebPlan, fastWebRun, webDoneText } from "../src/agent/fast-web.js";
import { RunManager } from "../src/agent/runs.js";
import { ScriptBrain } from "./fake-brain.js";

const plan = (text) => fastWebPlan(text, { os: "win32", early: "msedge" });

test("fastWebPlan recognises the user's exact browser+4399 command and common variants", () => {
  for (const text of [
    "打开浏览器并且打开四三九九",
    "呃， 打开浏览器，然后打开4399小游戏。",
    "帮我打开浏览器然后访问百度",
    "打开浏览器打开4399.com",
    "打开浏览器并且打开四三九九小游戏",
  ]) {
    const p = plan(text);
    assert.ok(p, `expected a local web plan for ${text}`);
    assert.equal(p.app, "msedge");
    assert.equal(p.search, false);
    assert.match(p.target.url, /^https:\/\/(www\.)?(4399\.com|baidu\.com)\//);
  }
  assert.equal(plan("打开浏览器并且打开四三九九").label, "4399");
  assert.equal(plan("用浏览器打开4399").label, "4399");
  assert.equal(plan("在浏览器里访问 bilibili.com").label, "bilibili.com");
  assert.equal(plan("打开 Chrome 并访问 www.baidu.com").app, "chrome");
  const en = fastWebPlan("open Edge and go to github.com", { os: "win32" });
  assert.equal(en?.app, "msedge");
  assert.equal(en?.target.url, "https://github.com/");
});

test("fastWebPlan supports explicit web searches and rejects further tasks/unknown targets", () => {
  const search = plan("打开浏览器并且搜索四三九九");
  assert.equal(search?.search, true);
  assert.equal(search?.label, "四三九九");
  assert.match(search.target.url, /^https:\/\/www\.bing\.com\/search\?q=/);
  assert.equal(plan("打开浏览器并且打开设置"), null, "unknown site stays with the planner");
  assert.equal(plan("打开浏览器并且打开四三九九然后点击开始"), null, "a further task must not be swallowed");
  assert.equal(plan("打开浏览器并且打开四三九九，再输入搜索词"), null);
  assert.equal(plan("打开浏览器"), null, "pure open is handled by fast-open");
  assert.equal(fastWebPlan("打开浏览器并且打开四三九九", { os: "win32", early: "Notepad" })?.app, "msedge");
});

test("webDoneText follows the user's language without claiming unverified success", () => {
  const p = plan("打开浏览器并且打开四三九九");
  assert.equal(webDoneText("打开浏览器并且打开四三九九", p), "已打开浏览器并打开 4399。");
  assert.equal(webDoneText("open Edge and go to github.com", fastWebPlan("open Edge and go to github.com", { os: "win32" })), "Opened github.com in the browser.");
});

test("RunManager finishes the browser+site take locally with no planner model", async () => {
  const provider = { name: "fake", baseUrl: "http://127.0.0.1:9/v1", model: "m" };
  const logs = [];
  const rt = { cfg: { provider, providers: [provider], agent: {}, logDir: mkdtempSync(join(tmpdir(), "osd-vfw-")) }, log: (m) => logs.push(m), run: (fn) => fn() };
  let plannerCalls = 0;
  const runs = new RunManager(rt, { planner: () => { plannerCalls++; return new ScriptBrain([{ text: "unused" }]); } });
  runs.early.os = "win32";
  runs.early.installed = () => null;
  const opened = [];
  runs.openWeb = async (app, target) => { opened.push([app, target.url]); return `ok: ${app} opened ${target.url}`; };
  runs.early.takes.set("t1", { app: "msedge", launched: true, at: Date.now() });
  const run = runs.start("打开浏览器并且打开四三九九", { context: {} });
  assert.equal(run.fastWeb, true);
  assert.equal(plannerCalls, 0);
  const result = await run.closed;
  assert.equal(result.ok, true);
  assert.equal(result.turns, 0);
  assert.equal(result.tool_calls, 1);
  assert.equal(result.text, "已打开浏览器并打开 4399。");
  assert.deepEqual(opened, [["msedge", "https://www.4399.com/"]]);
  await new Promise((ok) => setImmediate(ok));
  const mine = runs.events.filter((e) => e.run_id === run.id);
  assert.ok(mine.some((e) => e.type === "tool" && e.name === "open_app" && e.state === "done"));
  assert.ok(mine.some((e) => e.type === "step" && e.app === "msedge"));
  const final = mine.find((e) => e.type === "final");
  assert.equal(final?.ok, true);
  assert.equal(final?.text, result.text);
  assert.equal(mine.at(-1)?.state, "done");
  assert.ok(logs.some((l) => /agent fastweb msedge/.test(l)));
});

test("a failed page verification is reported honestly and a stopped run says stopped", async () => {
  const runs = {
    runs: new Map(), publish: () => {}, rt: { run: (fn) => fn(), log: () => {} },
    threads: { pick: () => ({ log: [], push() {}, save() {}, activate() {} }) },
    memory: { remember() {} }, evictOverflowRuns() {},
  };
  const failPlan = plan("打开浏览器并且打开四三九九");
  const failed = fastWebRun(runs, "打开浏览器并且打开四三九九", failPlan, {}, "continue", async () => "error: no page for https://www.4399.com/ appeared");
  const f = await failed.closed;
  assert.equal(f.ok, false);
  assert.equal(f.state, "error");
  assert.equal(f.text, "浏览器已打开，但还没有确认 4399 页面加载成功。");

  let release;
  const gate = new Promise((ok) => { release = ok; });
  const slow = fastWebRun(runs, "打开浏览器并且打开四三九九", failPlan, {}, "continue", async () => { await gate; return "ok: page"; });
  slow.stop();
  release();
  const s = await slow.closed;
  assert.equal(s.ok, false);
  assert.equal(s.state, "stopped");
});

test("a successful web open glides the virtual cursor to the browser and clicks after the page is confirmed", async () => {
  const order = [];
  const events = [];
  const runs = {
    runs: new Map(), events, publish: (ev) => {
      events.push(ev);
      order.push(ev.run_id ? `${ev.type}:${ev.action ?? ev.state ?? ""}` : ev.type);
    }, rt: {
      run: (fn) => fn(), log: () => {},
      engine: { x: {
        windowFrame: async () => ({ x: 200, y: 80, width: 1000, height: 700 }),
        op: async () => ({ x: 200, y: 80, width: 1000, height: 700, windowId: 424242 }),
      } },
    },
    threads: { pick: () => ({ log: [], push() {}, save() {}, activate() {} }) },
    memory: { remember() {} }, evictOverflowRuns() {},
  };
  const p = plan("打开浏览器并且打开四三九九");
  const run = fastWebRun(runs, "打开浏览器并且打开四三九九", p, {}, "continue", async () => { order.push("open:start"); return "ok: page shown"; });
  const result = await run.closed;
  assert.equal(result.ok, true);
  assert.deepEqual(order, [
    "status:planning", "tool:started", "status:acting", "approach:approach", "open:start", "tool:done", "step:click", "final:", "status:done",
  ]);
  const click = order.findIndex((x) => x === "step:click");
  assert.ok(click > order.indexOf("open:start") && click < order.indexOf("final:"));
  const clickEvent = events.find((e) => e.type === "step" && e.action === "click");
  assert.equal(clickEvent.window, 424242);
  assert.deepEqual(clickEvent.window_frame, { x: 200, y: 80, width: 1000, height: 700 });
});
