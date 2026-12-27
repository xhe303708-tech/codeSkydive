// QA voice-path latency regressions. Offline: loopback fake HTTP servers only, no live apps.
// 1) an early "open <app>" short-circuits the intent model (0 ms, no brain built);
// 2) ChatBrain.turn honours the caller's AbortSignal before headers and during a stalled SSE body;
// 3) classifyIntent ends a stalled intent model inside its client budget and fails open to "instruction".
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { performance } from "node:perf_hooks";
import { EarlyActions } from "../src/agent/early.js";
import { RunIntent } from "../src/agent/run-intent.js";
import { classifyIntent, intentTimeoutMs } from "../src/agent/intent.js";
import { ChatBrain } from "../src/agent/chat.js";

async function listen(handler) {
  const server = createServer(handler);
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  return { server, base: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections?.(); server.close(); } };
}

function stallHandler(counter) {
  return (req, res) => {
    counter.hits++;
    if (req.url.startsWith("/stall-headers")) return; // accept the request, never send headers
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n'); // headers + one chunk, then stall forever
  };
}

test("QA-INTENT-1: an early open action passes intent with no model call and sub-100ms overhead", async () => {
  const launched = [];
  const steps = [];
  const rt = {
    engine: { x: { client: { call: async () => ({ pid: 0 }) } } },
    run: (fn) => fn(),
    onStep: (ev) => steps.push(ev),
    log: () => {},
  };
  const early = new EarlyActions(rt, { os: "win32", installed: () => null, launch: async (app) => { launched.push(app); } });
  const t0 = performance.now();
  const heard = await early.heard("take-1", "打开浏览器");
  assert.deepEqual(heard, { app: "msedge" }, "the lead clause opens the Windows browser alias");
  assert.deepEqual(launched, ["msedge"]);
  assert.equal(steps.length, 1);
  assert.equal(steps[0].action, "open");

  let brainBuilds = 0;
  const planner = { intentBrain: () => { brainBuilds++; throw new Error("the intent model must not be built for an early action"); } };
  const runIntent = new RunIntent({ rt, planner, early, memory: { load: () => [] }, active: () => null });
  const verdict = await runIntent.check("打开浏览器");
  const elapsed = performance.now() - t0;
  assert.equal(verdict.by, "early");
  assert.equal(verdict.instruction, true);
  assert.equal(brainBuilds, 0, "no intent model round trip on the early path");
  assert.ok(elapsed < 100, `early open + intent check took ${elapsed.toFixed(1)} ms`);
});

test("QA-INTENT-2: ChatBrain.turn aborts promptly from the caller signal before headers and mid-stream", async () => {
  const counter = { hits: 0 };
  const srv = await listen(stallHandler(counter));
  try {
    for (const path of ["/stall-headers", "/stall-body"]) {
      const brain = new ChatBrain({ name: "fake", baseUrl: `${srv.base}${path}`, model: "m", timeoutMs: 10000, stream: true });
      const ctl = new AbortController();
      let abortedAt = 0;
      const timer = setTimeout(() => { abortedAt = performance.now(); ctl.abort(new Error("intent budget elapsed")); }, 120);
      let caught = null;
      try {
        await brain.turn({ messages: [], tools: [], signal: ctl.signal });
      } catch (e) { caught = e; }
      clearTimeout(timer);
      assert.ok(caught, `${path}: turn must reject when the caller aborts`);
      assert.equal(caught.message, "intent budget elapsed", `${path}: caller reason wins over a generic stream error`);
      const lag = performance.now() - abortedAt;
      assert.ok(lag < 800, `${path}: abort took ${lag.toFixed(1)} ms after the signal (timeoutMs is 10 s)`);
    }
    assert.equal(counter.hits, 2, "each path issued exactly one request; an aborted request is not retried");
  } finally { srv.close(); }
});

test("QA-INTENT-3: classifyIntent ends a stalled intent model inside its client budget and fails open", async () => {
  const counter = { hits: 0 };
  const srv = await listen(stallHandler(counter));
  try {
    const budget = intentTimeoutMs(); // default 1600 ms, tunable via CODESKYDIVE_INTENT_TIMEOUT_MS
    const brain = new ChatBrain({ name: "fake", baseUrl: `${srv.base}/stall-body`, model: "m", timeoutMs: 10000, stream: true });
    const t0 = performance.now();
    const verdict = await classifyIntent(brain, "打开浏览器", {}, { rewrite: true });
    const elapsed = performance.now() - t0;
    assert.equal(verdict.by, "fallback", "a timed-out intent check must fail open");
    assert.equal(verdict.instruction, true, "a lost check counts the take as an instruction");
    assert.match(verdict.reason, /check failed:.*abort/i);
    assert.equal(verdict.text, "打开浏览器", "without a rewrite the original take is kept");
    assert.equal(counter.hits, 1, "one HTTP attempt, not the ChatBrain retry budget");
    assert.ok(elapsed >= budget * 0.7, `intent timeout fired way before its ${budget} ms budget at ${elapsed.toFixed(0)} ms`);
    assert.ok(elapsed < budget + 1300, `intent verdict took ${elapsed.toFixed(0)} ms for a ${budget} ms budget; observed incident fallbacks took ~8 s`);
  } finally { srv.close(); }
});
