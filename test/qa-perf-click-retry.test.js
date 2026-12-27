// QA click/type delivery regressions at the NativeExecutor boundary (offline fake helper):
// - a background click that reports needs-focus retries once through the auto path with the same
//   bound window/size, but never steals input when the user is active or a game is in front;
// - typing prefers physical delivery when the user is idle, falls back to background if it fails,
//   and goes straight to background when the user is busy;
// - reads retry once after a lost helper connection, while input actions are never retried
//   (a retry could execute a click twice).
import { test } from "node:test";
import assert from "node:assert/strict";
import { NativeExecutor } from "../src/executor/native.js";
import { ConnectionLost } from "../src/executor/native/client.js";
import { runWithInputContext } from "../src/executor/input-context.js";

const ENV_KEYS = [
  "CODESKYDIVE_LEGACY_FOCUS", "CODESKYDIVE_ALLOW_STEAL", "CODESKYDIVE_BG_INPUT", "CODESKYDIVE_IDLE_GUARD_MS",
  "OPENSKYDIVE_LEGACY_FOCUS", "OPENSKYDIVE_ALLOW_STEAL", "OPENSKYDIVE_BG_INPUT", "OPENSKYDIVE_IDLE_GUARD_MS",
  "CODESKYDIVE_INPUT_MODE", "CODESKYDIVE_SYSTEM_INPUT", "OPENSKYDIVE_INPUT_MODE", "OPENSKYDIVE_SYSTEM_INPUT",
  "CODESKYDIVE_PERMISSION_STATE_DIR",
];

// Run a test body with the focus/physical-delivery escape hatches removed and an unreachable policy
// file (default auto + ask), then restore the host env.
async function withCleanEnv(fn) {
  const saved = {};
  for (const k of ENV_KEYS) { saved[k] = process.env[k]; delete process.env[k]; }
  process.env.CODESKYDIVE_PERMISSION_STATE_DIR = process.execPath; // file path: reads fail -> defaults
  try { return await fn(); } finally {
    for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
}

// Explicit approval for tests that exercise the system-input (physical) fallback.
const approved = (fn) => runWithInputContext({ authorize: async () => ({ allow: true }) }, fn);

function makeExecutor(handler) {
  const calls = [];
  const client = {
    call: async (op, args, opts) => { calls.push({ op, args, opts }); return handler(op, args, calls.length); },
    close() {},
  };
  const ex = new NativeExecutor({}, () => {}, {
    client,
    cdp: null,
    names: { resolve: async (app) => app },
    admin: { activeClient: async () => null, refresh: () => ({ enabled: false }) },
  });
  return { ex, calls };
}

test("QA-CLICK-1: a background needs-focus click retries once via auto with the same window/size binding", () => withCleanEnv(async () => {
  const { ex, calls } = makeExecutor((op, args) => {
    if (op === "click" && args.route === "background") throw new Error("native click: needs-focus (window not foreground)");
    if (op === "click" && args.route === "auto") return { ok: true, effect: "changed" };
    if (op === "idle_state") return { idle_ms: 5000, busy: false, game_foreground: null };
    throw new Error(`unexpected ${op}`);
  });
  ex.sizes.set("edge.exe", { width: 800, height: 600 });
  ex.windows.set("edge.exe", { id: 77, x: 0, y: 0, width: 800, height: 600 });
  const before = Date.now();
  const reply = await approved(() => ex.click("edge.exe", [100, 50], { route: "background" }));
  assert.equal(reply, "ok");
  assert.equal(calls.length, 3, "background click -> idle_state guard -> one auto retry");
  assert.deepEqual(calls.map((c) => c.op), ["click", "idle_state", "click"]);
  assert.equal(calls[0].args.route, "background");
  assert.equal(calls[2].args.route, "auto");
  assert.equal(calls[2].args.window, 77, "the retry stays bound to the captured window");
  assert.deepEqual(calls[2].args.size, { width: 800, height: 600 }, "the retry keeps the captured size");
  assert.deepEqual(calls[2].args.target, [100, 50]);
  assert.ok(calls.filter((c) => c.op === "click").every((c) => c.args.app === "edge.exe"));
  assert.ok(ex.lastInputAt >= before, "the click is still recorded as input for cache freshness");
}));

test("QA-CLICK-2: needs-focus never falls back to physical input while the user is busy", () => withCleanEnv(async () => {
  const { ex, calls } = makeExecutor((op) => {
    if (op === "click") throw new Error("native click: needs-focus");
    if (op === "idle_state") return { idle_ms: 50, busy: true, game_foreground: null };
    throw new Error(`unexpected ${op}`);
  });
  await assert.rejects(ex.click("edge.exe", [100, 50], { route: "background" }), /click deferred without stealing mouse\/focus: user keyboard\/mouse is active/);
  assert.deepEqual(calls.map((c) => c.op), ["click", "idle_state"], "one idle_state probe and no auto/physical retry");
}));

test("QA-CLICK-3: a helper user-busy refusal is final and surfaces the deferred reason without retry", () => withCleanEnv(async () => {
  const { ex, calls } = makeExecutor((op, args) => {
    if (op === "click" && args.route === "background") throw new Error("native click: user-busy: a game is in the foreground");
    throw new Error(`unexpected ${op}`);
  });
  await assert.rejects(ex.click("edge.exe", [10, 10], { route: "background" }), /click deferred: user keyboard\/mouse is active or a game is in front/);
  assert.equal(calls.length, 1, "user-busy is not retried on another route");
  assert.equal(calls[0].args.route, "background");
}));

test("QA-CLICK-4: type goes physical first when idle and falls back to background when physical delivery fails", () => withCleanEnv(async () => {
  const { ex, calls } = makeExecutor((op, args) => {
    if (op === "idle_state") return { idle_ms: 5000, busy: false, game_foreground: null };
    if (op === "type" && args.route === "background") return { ok: true };
    if (op === "type") throw new Error("native type: needs-focus");
    throw new Error(`unexpected ${op}`);
  });
  await approved(() => ex.type("note.exe", "hello"));
  assert.deepEqual(calls.map((c) => `${c.op}:${c.args.route ?? "-"}`), ["idle_state:-", "type:-", "type:background"],
    "idle user -> one physical attempt -> one background fallback");
  assert.deepEqual(calls.map((c) => c.args.text), [undefined, "hello", "hello"]);
  assert.ok(calls.filter((c) => c.op === "type").every((c) => c.args.app === "note.exe"));
}));

test("QA-CLICK-5: type goes straight to background when the user is active (no physical attempt)", () => withCleanEnv(async () => {
  const { ex, calls } = makeExecutor((op, args) => {
    if (op === "idle_state") return { idle_ms: 20, busy: true, game_foreground: null };
    if (op === "type" && args.route === "background") return { ok: true };
    throw new Error(`unexpected ${op}:${args?.route}`);
  });
  await ex.type("note.exe", "hello");
  assert.deepEqual(calls.map((c) => `${c.op}:${c.args.route ?? "-"}`), ["idle_state:-", "type:background"]);
  assert.equal(calls[1].args.text, "hello");
}));

test("QA-CLICK-6: a read retries once after ConnectionLost, an input action never retries", () => withCleanEnv(async () => {
  let axCalls = 0;
  const { ex, calls } = makeExecutor((op) => {
    if (op === "ax") {
      axCalls++;
      if (axCalls === 1) throw new ConnectionLost("native helper connection closed");
      return { ok: true, text: "1 button OK" };
    }
    if (op === "click") throw new ConnectionLost("native helper connection closed");
    throw new Error(`unexpected ${op}`);
  });
  assert.equal(await ex.ax("edge.exe"), "1 button OK");
  assert.equal(axCalls, 2, "the dropped read is retried exactly once");
  assert.equal(calls.length, 2);

  await assert.rejects(ex.click("edge.exe", [10, 10]), /native helper connection closed/);
  assert.equal(calls.length, 3, "the click is sent once even when the connection drops mid-call");
  assert.equal(calls[2].op, "click");
}));
