// Planner failures are named for the user (failure.js, run-failure.js): no second model takes over.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeExecutor } from "./fake-llm.js";
import { RunManager } from "../src/agent/runs.js";
import { ChatBrain } from "../src/agent/chat.js";
import { failureKind, quotaGone, retryStatus } from "../src/agent/failure.js";
import { Engine } from "../src/engine.js";

const OWN = { name: "gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-3-flash", convention: "norm1000" };
const LOCAL = { name: "local-qwen4", baseUrl: "http://127.0.0.1:8130/v1", model: "qwen4", convention: "norm1000" };
const LIVE = { name: "gemini-live", baseUrl: "", realtime: "gemini-live", model: "gemini-3.1-flash-live-preview" };
const failing = (err) => ({ async turn() { throw err; }, close() {} });

function manager({ planner, providers = [OWN], provider = providers[0], agent = {} }) {
  const cfg = { provider: { ...provider }, providers: providers.map((p) => ({ ...p })), agent, logDir: mkdtempSync(join(tmpdir(), "osd-fail-")) };
  const rt = { cfg, log: () => {}, engine: new Engine(new FakeExecutor(), null, { pollMs: 20 }), run: (fn) => fn() };
  return new RunManager(rt, { planner: () => planner });
}

function collect(runs) {
  const events = [];
  runs.subscribe((e) => events.push(e));
  return events;
}

test("failure kinds: the status first, the text only where it cannot decide", () => {
  const k = (msg, status, opts) => failureKind(Object.assign(new Error(msg), status ? { status } : {}), [], opts);
  assert.equal(k("gemini: HTTP 429 RESOURCE_EXHAUSTED You exceeded your current quota", 429), "quota");
  assert.equal(k('openai: HTTP 429 {"error":{"type":"insufficient_quota"}}', 429), "quota");
  assert.equal(k("relay: HTTP 402 Insufficient balance"), "quota");
  assert.equal(k("deepseek: HTTP 400 余额不足"), "quota");
  assert.equal(k("gemini: HTTP 400 API key not valid. Please pass a valid API key.", 400), "key");
  assert.equal(k("openai: HTTP 401 Incorrect API key provided"), "key");
  assert.equal(k('gemini-badkey: HTTP 400 [{"error":{"code":400,"message":"Please pass a valid API key","status":"INVALID_ARGUMENT"}}]'), "key", "Google's answer of 2026-12-21");
  assert.equal(k("relay: HTTP 403 forbidden"), "key");
  assert.equal(k("doubao-live: no API key; paste a Doubao speech API key in Settings"), "key");
  assert.equal(k('doubao-live: websocket failed (HTTP 401 {"error":{"code":"45000010","message":"Invalid X-Api-Key"}})'), "key");
  assert.equal(k('relay: HTTP 404 {"error":{"message":"The model gpt-9 does not exist"}}'), "model");
  assert.equal(k("relay: HTTP 400 model not found: qwen9"), "model");
  assert.equal(k("openai: HTTP 429 Rate limit reached for gpt-5 in organization. Please try again in 20s.", 429), "busy");
  assert.equal(k("relay-timeout-test: model timeout after 15000 ms"), "timeout");
  assert.equal(k("ollama (http://127.0.0.1:11434/v1) unreachable: fetch failed (ECONNREFUSED)", 0, { local: true }), "local");
  assert.equal(k("relay (http://10.0.0.2/v1) unreachable: fetch failed (ECONNREFUSED)"), "network");
  assert.equal(k("relay (https://x) unreachable: fetch failed (ENOTFOUND)"), "network");
  assert.equal(k("doubao-live: websocket failed"), "network");
  assert.equal(k("gemini-live: session closed (1011 internal error)"), "error");
  assert.equal(k("relay: HTTP 500 upstream went away"), "error");
  assert.equal(k("relay: HTTP 503 the credit union is closed for maintenance"), "error", "a 5xx never reads as quota from its words");
  assert.equal(failureKind(new Error("relay-quota-test (http://192.168.50.8:18797/v1) unreachable: fetch failed (ECONNREFUSED)"), ["relay-quota-test"]), "network", "a provider name never decides the reason");
  assert.ok(quotaGone(429, '{"error":{"code":"insufficient_quota"}}'));
  assert.ok(!quotaGone(429, "Too many requests, slow down"));
  assert.deepEqual(retryStatus({ status: 429, wait_ms: 2400, attempt: 1 }), ["retrying", "2 s"]);
  assert.deepEqual(retryStatus({ status: 502, from: "relay-a", switched_to: "relay-b", wait_ms: 0 }), ["switching", "relay-b"]);
});

test("a named planner failure ends the run with its reason and no other model", async () => {
  const runs = manager({ planner: failing(Object.assign(new Error("gemini: HTTP 429 You exceeded your current quota"), { status: 429 })) });
  const events = collect(runs);
  const r = await runs.start("open calculator").done;
  assert.equal(r.ok, false);
  assert.equal(r.code, "model_failed");
  const fin = events.find((e) => e.type === "final");
  assert.deepEqual(fin.fallback, { reason: "quota", from: "gemini-3-flash" });
  assert.match(fin.text, /quota/, "the error text stays for the details");
  assert.equal(events.some((e) => e.type === "fallback"), false);
});

test("a key that is not valid and a timeout are told as such", async () => {
  for (const [err, reason] of [
    [Object.assign(new Error("relay: HTTP 401 invalid api key"), { status: 401 }), "key"],
    [new Error("gemini: model timeout after 15000 ms"), "timeout"],
  ]) {
    const runs = manager({ planner: failing(err) });
    const events = collect(runs);
    await runs.start("open calculator").done;
    const fin = events.find((e) => e.type === "final");
    assert.equal(fin.code, "model_failed");
    assert.equal(fin.fallback.reason, reason);
  }
});

test("a local model that is not running is named local", async () => {
  const runs = manager({ planner: failing(new Error("local-qwen4 (http://127.0.0.1:8130/v1) unreachable: fetch failed (ECONNREFUSED)")), providers: [LOCAL] });
  const events = collect(runs);
  await runs.start("open calculator").done;
  assert.deepEqual(events.find((e) => e.type === "final").fallback, { reason: "local", from: "qwen4" });
});

test("a failing live planner is named by its service", async () => {
  const runs = manager({
    planner: failing(new Error('doubao-live: websocket failed (HTTP 401 {"message":"Invalid X-Api-Key"})')),
    providers: [OWN, LIVE], provider: LIVE, agent: { decider: "local", provider: LIVE.name, realtime: true },
  });
  const events = collect(runs);
  await runs.start("open calculator", { provider: LIVE.name }).done;
  const fin = events.find((e) => e.type === "final");
  assert.equal(fin.fallback.reason, "key");
  assert.equal(fin.fallback.from, "Gemini Live");
});

test("a stop is not a failure: no fallback report", async () => {
  const own = { turn: ({ signal }) => new Promise((_, fail) => signal.addEventListener("abort", () => fail(signal.reason))) };
  const runs = manager({ planner: own });
  const events = collect(runs);
  const run = runs.start("open calculator");
  setTimeout(() => runs.stop(run.id), 20);
  const r = await run.done;
  assert.equal(r.state, "stopped");
  assert.equal(events.some((e) => e.type === "fallback"), false);
});

test("ChatBrain fails fast on a used-up quota, and retries a plain 429", async () => {
  let hits = 0;
  const server = createServer((req, res) => {
    hits++;
    const quota = req.url.includes("quota");
    res.writeHead(429, { "content-type": "application/json", "retry-after": "0.01" });
    res.end(JSON.stringify({ error: { message: quota ? "You exceeded your current quota" : "slow down" } }));
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const fast = new ChatBrain({ name: "q", baseUrl: `${base}/quota`, model: "m" });
    fast.failFast = true;
    await assert.rejects(fast.turn({ messages: [], tools: [] }), /HTTP 429/);
    assert.equal(hits, 1, "no retry for a used-up quota");
    hits = 0;
    const busy = new ChatBrain({ name: "b", baseUrl: `${base}/busy`, model: "m" });
    busy.failFast = true;
    await assert.rejects(busy.turn({ messages: [], tools: [] }), /HTTP 429/);
    assert.equal(hits, 5, "a plain 429 keeps its retries");
  } finally { server.close(); }
});
