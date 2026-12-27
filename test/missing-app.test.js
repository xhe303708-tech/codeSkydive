// A planner that keeps observing an app the helper cannot find must not spend the whole turn budget.
import { test } from "node:test";
import assert from "node:assert/strict";
import { missingAppFailure, missingAppAnswer } from "../src/agent/missing-app.js";
import { AgentRun } from "../src/agent/loop.js";
import { ScriptBrain, tc } from "./fake-brain.js";

const MISSING = "error: native ax: not-found: no running app or program named 图片和视频";

test("the missing-app guard counts failed observes per app and resets after a success", () => {
  const guard = missingAppFailure();
  const note = (ok, name = "observe") => { const out = { text: ok ? "ok" : MISSING }; guard.note(name, { app: "图片和视频" }, out, ok); return out.missingTarget; };
  assert.equal(note(false), undefined);
  assert.equal(note(false), undefined);
  assert.equal(note(true), undefined, "a successful read clears the count");
  assert.equal(note(false), undefined);
  assert.equal(note(false), undefined);
  assert.equal(note(false), "图片和视频", "the third failed observe trips");
  const other = { text: MISSING }; guard.note("observe", { app: "weixin.exe" }, other, false);
  assert.equal(other.missingTarget, undefined, "other apps have their own count");
  const click = { text: MISSING }; guard.note("click", { app: "图片和视频" }, click, false);
  assert.equal(click.missingTarget, undefined, "only observe is counted");
});

test("the stop answer is in the user's language", () => {
  assert.match(missingAppAnswer("图片和视频", ["点击页面的雷神加速器"]), /^未完成：找不到“图片和视频”/);
  assert.match(missingAppAnswer("Photos", ["open Photos"]), /^Not done: no running app or window named "Photos"/);
});

test("three failed observes of a missing app end the run with a clear answer", async () => {
  const rt = {
    run: (fn) => fn(), log() {},
    engine: { x: { ax: async () => { throw new Error("native ax: not-found: no running app or program named 图片和视频"); } } },
  };
  const brain = new ScriptBrain(Array.from({ length: 8 }, () => ({ calls: [tc("o", "observe", { app: "图片和视频", screenshot: true })] })));
  const run = new AgentRun({ id: "r", instruction: "我现在需要你点击页面的雷神加速器", brain, rt, emit() {} });
  const res = await run.start();
  assert.equal(res.ok, false);
  assert.match(res.text, /^未完成：找不到“图片和视频”/);
  assert.equal(brain.requests.length, 3, "the run stops after the third failed observe");
  assert.ok(run.thread.log.some((m) => m.role === "tool"), "the failed results are still recorded");
});
