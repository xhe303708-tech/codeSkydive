// Deterministic offline regression tests for the voice intent gate:
// the local imperative fast path, its HTTP wiring, the failed-model cooldown and the
// skip of a provider whose recent first token is slower than the intent budget.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localDirectIntent, stripLeadFiller } from "../src/agent/local-intent.js";
import { intentTimeoutMs, DEFAULT_INTENT_TIMEOUT_MS } from "../src/agent/intent.js";
import { RunIntent } from "../src/agent/run-intent.js";
import { RunManager } from "../src/agent/runs.js";
import { agentRoute } from "../src/agent/http.js";
import { RunPlanner } from "../src/agent/run-planner.js";
import { ChatBrain, noteFirstTokenMs, clearRecentFirstTokens } from "../src/agent/chat.js";
import { ScriptBrain } from "./fake-brain.js";

const provider = { name: "fake", baseUrl: "http://127.0.0.1:9/v1", model: "m" };
function runtime() {
  return { cfg: { provider, providers: [provider], agent: {}, logDir: mkdtempSync(join(tmpdir(), "osd-vli-")) }, log() {} };
}

test("local fast path accepts clear imperatives after filler/politeness and rejects everything else", () => {
  for (const t of ["打开浏览器", "嗯， 打开浏览器", "嗯打开浏览器吧", "请帮我打开计算器", "打开浏览器并且打开四三九九", "点击蓝色按钮", "最大化窗口", "open Notes", "um, open Notepad", "please click the blue button", "can you scroll down?"]) {
    assert.deepEqual(localDirectIntent(t), { instruction: true, reason: "direct command", by: "fastpath" }, t);
  }
  for (const t of ["", "   ", "晚上吃什么", "我刚才打开了浏览器", "别打开浏览器", "为什么浏览器打不开", "嗯嗯", "我在想这个按钮是不是蓝色", "x".repeat(200)]) {
    assert.equal(localDirectIntent(t), null, t);
  }
  assert.equal(stripLeadFiller("嗯，打开浏览器"), "打开浏览器");
  assert.equal(stripLeadFiller("um, open Notes"), "open Notes");
});

test("intent timeout stays inside the apps' 2 s budget and can be overridden", () => {
  const old = process.env.CODESKYDIVE_INTENT_TIMEOUT_MS;
  delete process.env.CODESKYDIVE_INTENT_TIMEOUT_MS;
  try {
    assert.equal(DEFAULT_INTENT_TIMEOUT_MS, 1600);
    assert.equal(intentTimeoutMs(), 1600);
    process.env.CODESKYDIVE_INTENT_TIMEOUT_MS = "900";
    assert.equal(intentTimeoutMs(), 900);
    process.env.CODESKYDIVE_INTENT_TIMEOUT_MS = "5";
    assert.equal(intentTimeoutMs(), 1600, "too small values fall back to the default");
  } finally {
    if (old === undefined) delete process.env.CODESKYDIVE_INTENT_TIMEOUT_MS;
    else process.env.CODESKYDIVE_INTENT_TIMEOUT_MS = old;
  }
});

test("POST /agent/intent answers direct commands by fastpath with no model call and keeps rewrite text", async () => {
  const brain = new ScriptBrain([{ text: '{"instruction": false, "reason": "chat"}' }]);
  const runs = new RunManager(runtime(), { intent: () => brain });
  const srv = createServer((req, res) => agentRoute(req, res, new URL(req.url, "http://h"), runs));
  await new Promise((ok) => srv.listen(0, "127.0.0.1", ok));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const post = (body) => fetch(`${base}/agent/intent`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  try {
    const res = await post({ text: "嗯，打开浏览器", rewrite: true, vocabulary: ["codeSkydive"] });
    assert.deepEqual(await res.json(), { instruction: true, reason: "direct command", by: "fastpath", text: "嗯，打开浏览器" });
    assert.equal(brain.requests.length, 0, "the intent model was not called for a clear command");
    // Non-command talk still goes to the model.
    assert.deepEqual(await (await post({ text: "晚上吃什么" })).json(), { instruction: false, reason: "chat", by: "model" });
    assert.equal(brain.requests.length, 1);
    assert.equal(runs.runs.size, 0, "the intent route never starts a run");
  } finally { srv.close(); }
});

test("direct callers without options.local keep the model path (API compatibility)", async () => {
  const brain = new ScriptBrain([{ text: '{"instruction": true, "reason": "task"}' }]);
  const runs = new RunManager(runtime(), { intent: () => brain });
  const v = await runs.intent("打开浏览器");
  assert.equal(v.by, "model");
  assert.equal(brain.requests.length, 1);
});

test("a failed intent model is cooled down: the fallback answers at once without another request", async () => {
  let calls = 0;
  const broken = { turn: async () => { calls++; throw new Error("HTTP 503"); } };
  const planner = { intentBrain: () => broken };
  const ri = new RunIntent({ rt: { log() {} }, planner, early: { matching: () => null }, memory: { load: () => [] } });
  const first = await ri.check("晚上吃什么", { local: true });
  assert.equal(first.by, "fallback");
  assert.equal(calls, 1);
  const t0 = Date.now();
  const second = await ri.check("再聊聊这个", { local: true });
  assert.equal(second.by, "fallback");
  assert.equal(second.reason, "intent model failed recently");
  assert.equal(calls, 1, "the model was not called again during the cooldown");
  assert.ok(Date.now() - t0 < 200);
  // Local commands and fillers are still answered without touching the cooled-down model.
  const fast = await ri.check("嗯，打开计算器", { local: true });
  assert.equal(fast.by, "fastpath");
  assert.equal(calls, 1);
});

test("the intent brain is skipped when the provider's recent first token is slower than the budget", () => {
  clearRecentFirstTokens();
  const slow = { name: "slow", baseUrl: "https://api.example.com/v1", model: "m", apiKey: "sk-test" };
  const logs = [];
  const rt = { cfg: { provider: slow, providers: [slow], agent: {}, logDir: mkdtempSync(join(tmpdir(), "osd-vlp-")) }, log: (m) => logs.push(m) };
  const planner = new RunPlanner({ rt });
  noteFirstTokenMs(slow, 4000);
  assert.equal(planner.intentBrain(), null);
  assert.ok(logs.some((l) => /intent check skipped/.test(l)));
  clearRecentFirstTokens();
  const brain = planner.intentBrain();
  assert.ok(brain instanceof ChatBrain);
  clearRecentFirstTokens();
});
