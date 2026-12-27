// NativeExecutor input modes: independent background/system routes with the authorization boundary.
// Offline fake client/CDP only; temp policy dirs, no helper process, no live input.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NativeExecutor } from "../src/executor/native.js";
import { runWithInputContext } from "../src/executor/input-context.js";

const ENV_KEYS = [
  "CODESKYDIVE_INPUT_MODE", "CODESKYDIVE_SYSTEM_INPUT", "OPENSKYDIVE_INPUT_MODE", "OPENSKYDIVE_SYSTEM_INPUT",
  "CODESKYDIVE_LEGACY_FOCUS", "CODESKYDIVE_BG_INPUT", "CODESKYDIVE_ALLOW_STEAL",
  "OPENSKYDIVE_LEGACY_FOCUS", "OPENSKYDIVE_BG_INPUT", "OPENSKYDIVE_ALLOW_STEAL",
  "CODESKYDIVE_PERMISSION_STATE_DIR", "CODESKYDIVE_IDLE_GUARD_MS", "CODESKYDIVE_CLICK_ROUTE",
];

// Isolated state dir with an optional input-policy.json and no host env overrides.
async function withState(opts, fn) {
  const dir = mkdtempSync(join(tmpdir(), "osd-input-exec-"));
  if (opts?.policy) writeFileSync(join(dir, "input-policy.json"), JSON.stringify(opts.policy));
  const saved = {};
  for (const k of ENV_KEYS) { saved[k] = process.env[k]; delete process.env[k]; }
  process.env.CODESKYDIVE_PERMISSION_STATE_DIR = dir;
  for (const [k, v] of Object.entries(opts?.env ?? {})) process.env[k] = v;
  try { return await fn(dir); } finally {
    for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    rmSync(dir, { recursive: true, force: true });
  }
}

function makeExecutor(handler, { cdp = null } = {}) {
  const calls = [];
  const client = {
    call: async (op, args, opts) => { calls.push({ op, args, opts }); return handler(op, args, calls.length, opts); },
    close() {},
  };
  const ex = new NativeExecutor({}, () => {}, {
    client, cdp, names: { resolve: async (app) => app }, verify: null, canvasClick: null,
    admin: { activeClient: async () => null, refresh: () => ({ enabled: false }) },
  });
  return { ex, calls };
}
const approved = (fn, seen = []) => runWithInputContext({ authorize: async (req) => { seen.push(req); return { allow: true }; } }, fn);
const denied = (fn, seen = []) => runWithInputContext({ authorize: async (req) => { seen.push(req); return { allow: false, reason: "test denial" }; } }, fn);
const ops = (calls) => calls.map((c) => `${c.op}:${c.args.route ?? "-"}`);

test("background mode never falls back to auto and reports system-input-required", () => withState({}, async () => {
  const { ex, calls } = makeExecutor((op, args) => { throw new Error(`native ${op}: needs-focus (test)`); });
  await assert.rejects(ex.click("edge.exe", [10, 10], { input: "background" }), (e) => e.code === "system-input-required" && /system-input-required/.test(e.message));
  assert.deepEqual(ops(calls), ["click:background"], "no idle_state probe and no auto retry");
  calls.length = 0;
  await assert.rejects(ex.type("note.exe", "hi", { input: "background" }), (e) => e.code === "system-input-required");
  assert.deepEqual(ops(calls), ["type:background"], "background type never probes idle_state or tries physical");
  calls.length = 0;
  await assert.rejects(ex.drag("note.exe", [1, 2], [3, 4], { mode: "background" }), (e) => e.code === "system-input-required");
  assert.deepEqual(ops(calls), ["drag:background"]);
}));

test("persisted background policy applies without a per-call override", () => withState({ policy: { mode: "background", systemInput: "ask" } }, async () => {
  const { ex, calls } = makeExecutor((op) => {
    if (op === "click") throw new Error("native click: needs-focus");
    throw new Error(`unexpected ${op}`);
  });
  await assert.rejects(ex.click("edge.exe", [1, 2]), (e) => e.code === "system-input-required");
  assert.deepEqual(ops(calls), ["click:background"]);
}));

test("auto needs-focus fallback asks the authorizer once and proceeds when allowed", () => withState({}, async () => {
  const { ex, calls } = makeExecutor((op, args) => {
    if (op === "click" && args.route === "background") throw new Error("native click: needs-focus (window not foreground)");
    if (op === "click" && args.route === "auto") return { ok: true, effect: "changed" };
    if (op === "idle_state") return { idle_ms: 5000, busy: false, game_foreground: null };
    throw new Error(`unexpected ${op}`);
  });
  const seen = [];
  assert.equal(await approved(() => ex.click("edge.exe", [100, 50]), seen), "ok");
  assert.equal(seen.length, 1, "authorizer asked exactly once for the fallback");
  assert.deepEqual(seen[0], { app: "edge.exe", op: "click", mode: "auto", reason: "click background route needs focus" });
  assert.deepEqual(ops(calls), ["click:background", "idle_state:-", "click:auto"]);
  assert.deepEqual(calls[2].args.target, [100, 50]);
}));

test("auto denial returns a clear error and never dispatches the auto route", () => withState({}, async () => {
  const { ex, calls } = makeExecutor((op, args) => {
    if (op === "click" && args.route === "background") throw new Error("native click: needs-focus");
    if (op === "idle_state") return { idle_ms: 5000, busy: false, game_foreground: null };
    throw new Error(`unexpected ${op}:${args?.route}`);
  });
  const seen = [];
  await assert.rejects(denied(() => ex.click("edge.exe", [10, 10]), seen), (e) => e.code === "input-denied" && /input-denied/.test(e.message) && /system-input-required/.test(e.message));
  assert.equal(seen.length, 1);
  assert.equal(seen[0].mode, "auto");
  assert.deepEqual(ops(calls), ["click:background", "idle_state:-"], "no auto/physical retry after denial");
}));

test("caller idleness is checked before the authorizer; a busy user never triggers a system prompt", () => withState({}, async () => {
  const { ex, calls } = makeExecutor((op, args) => {
    if (op === "click" && args.route === "background") throw new Error("native click: needs-focus");
    if (op === "idle_state") return { idle_ms: 20, busy: true, game_foreground: null };
    throw new Error(`unexpected ${op}:${args?.route}`);
  });
  const seen = [];
  await assert.rejects(approved(() => ex.click("edge.exe", [10, 10]), seen), /click deferred without stealing mouse\/focus: user keyboard\/mouse is active/);
  assert.equal(seen.length, 0, "authorization only requested once physical input could actually run");
  assert.deepEqual(ops(calls), ["click:background", "idle_state:-"]);
}));

test("without an authorizer the input policy decides; systemInput=allow proceeds, deny/ask deny", async () => {
  const handler = (op, args) => {
    if (op === "click" && args.route === "background") throw new Error("native click: needs-focus");
    if (op === "click" && args.route === "auto") return { ok: true, effect: "changed" };
    if (op === "idle_state") return { idle_ms: 5000, busy: false, game_foreground: null };
    throw new Error(`unexpected ${op}`);
  };
  await withState({ policy: { mode: "auto", systemInput: "allow" } }, async () => {
    const { ex, calls } = makeExecutor(handler);
    assert.equal(await ex.click("edge.exe", [10, 10]), "ok");
    assert.deepEqual(ops(calls), ["click:background", "idle_state:-", "click:auto"]);
  });
  for (const systemInput of ["ask", "deny"]) {
    await withState({ policy: { mode: "auto", systemInput } }, async () => {
      const { ex, calls } = makeExecutor(handler);
      await assert.rejects(ex.click("edge.exe", [10, 10]), (e) => e.code === "input-denied" && /system-input-required/.test(e.message));
      assert.deepEqual(ops(calls), ["click:background", "idle_state:-"]);
    });
  }
});

test("legacy focus env permits physical-first typing without an authorizer or idle probe", () => withState({ env: { CODESKYDIVE_LEGACY_FOCUS: "1" } }, async () => {
  const { ex, calls } = makeExecutor((op) => {
    if (op === "type") return { ok: true };
    throw new Error(`unexpected ${op}`);
  });
  assert.equal(await ex.type("note.exe", "hi"), "ok");
  assert.deepEqual(ops(calls), ["type:-"]);
  assert.equal(calls[0].args.text, "hi");
}));

test("explicit system mode authorizes before any click, skips CDP; denial dispatches nothing", () => withState({}, async () => {
  const cdp = { calls: [], async tryOp(op, args) { this.calls.push({ op, args }); return { ok: true, via: "cdp" }; } };
  const { ex, calls } = makeExecutor(() => ({ ok: true, effect: "changed" }), { cdp });
  const order = [], seen = [];
  const reply = await runWithInputContext({
    authorize: async (req) => { order.push("authorize"); seen.push(req); return { allow: true }; },
  }, async () => {
    const r = await ex.click("code.exe", [5, 5], { input: "system" });
    order.push(...ops(calls).map((o) => `client:${o}`));
    return r;
  });
  assert.equal(reply, "ok");
  assert.equal(cdp.calls.length, 0, "explicit system skips CDP");
  assert.deepEqual(order, ["authorize", "client:click:physical"]);
  assert.deepEqual(seen[0], { app: "code.exe", op: "click", mode: "system", reason: "click explicitly requests system input" });
  calls.length = 0;
  await assert.rejects(denied(() => ex.click("code.exe", [5, 5], { mode: "system" })), (e) => e.code === "input-denied");
  assert.equal(calls.length, 0, "denied system click dispatches nothing");
  await assert.rejects(denied(() => ex.click("code.exe", [5, 5], { useSystemInput: true })), (e) => e.code === "input-denied");
  await assert.rejects(denied(() => ex.click("code.exe", [5, 5], { route: "physical" })), (e) => e.code === "input-denied");
  assert.equal(calls.length, 0);
  assert.equal(cdp.calls.length, 0);
}));

test("physical-first typing under auto asks; denial falls back to background delivery", () => withState({}, async () => {
  const mk = () => makeExecutor((op, args) => {
    if (op === "idle_state") return { idle_ms: 5000, busy: false, game_foreground: null };
    if (op === "type") return { ok: true };
    throw new Error(`unexpected ${op}`);
  });
  const deniedEx = mk();
  const seen = [];
  assert.equal(await denied(() => deniedEx.ex.type("note.exe", "hi"), seen), "ok");
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0], { app: "note.exe", op: "type", mode: "auto", reason: "type will use physical foreground delivery" });
  assert.deepEqual(ops(deniedEx.calls), ["idle_state:-", "type:background"], "denied auto typing uses background delivery");
  assert.equal(deniedEx.calls[1].args.text, "hi");
  const okEx = mk();
  const seen2 = [];
  assert.equal(await approved(() => okEx.ex.type("note.exe", "hi"), seen2), "ok");
  assert.equal(seen2.length, 1);
  assert.deepEqual(ops(okEx.calls), ["idle_state:-", "type:-"], "granted idle typing stays physical-first with no route override");
}));

test("authorized physical typing that fails falls back; explicit system failure does not", async () => {
  await withState({}, async () => {
    const { ex, calls } = makeExecutor((op, args) => {
      if (op === "idle_state") return { idle_ms: 5000, busy: false, game_foreground: null };
      if (op === "type" && args.route === "background") return { ok: true };
      if (op === "type") throw new Error("native type: needs-focus");
      throw new Error(`unexpected ${op}`);
    });
    assert.equal(await approved(() => ex.type("note.exe", "hi")), "ok");
    assert.deepEqual(ops(calls), ["idle_state:-", "type:-", "type:background"]);
  });
  await withState({}, async () => {
    const { ex, calls } = makeExecutor((op) => {
      if (op === "type") throw new Error("native type: needs-focus");
      throw new Error(`unexpected ${op}`);
    });
    const seen = [];
    await assert.rejects(approved(() => ex.type("note.exe", "hi", { input: "system" }), seen), /needs-focus/);
    assert.equal(seen[0].mode, "system");
    assert.deepEqual(ops(calls), ["type:physical"], "explicit system never falls back to background");
    const deniedEx = makeExecutor(() => { throw new Error("unexpected dispatch"); });
    await assert.rejects(denied(() => deniedEx.ex.type("note.exe", "hi", { input: "system" })), (e) => e.code === "input-denied");
    assert.equal(deniedEx.calls.length, 0, "denied explicit system typing dispatches nothing");
  });
});

test("explicit overrides win over policy; background click via CDP needs no approval", () => withState({ policy: { mode: "system", systemInput: "deny" } }, async () => {
  const cdp = { calls: [], async tryOp(op, args) { this.calls.push({ op, args }); return { ok: true, via: "cdp" }; } };
  const { ex, calls } = makeExecutor(() => { throw new Error("helper should not be called"); }, { cdp });
  assert.equal(await ex.click("code.exe", [1, 2], { input: "background" }), "ok");
  assert.equal(cdp.calls.length, 1, "CDP is background input and succeeds first");
  assert.equal(calls.length, 0);
}));

test("binding args forward window/pid/size/capture_id/opId to type and key helper requests", () => withState({}, async () => {
  const { ex, calls } = makeExecutor((op) => (op === "type" || op === "key" ? { ok: true, pressed: 1 } : { ok: true }));
  const opts = { input: "system", window: 77, pid: 9, size: { width: 800, height: 600 }, captureId: "cap-1", opId: "op-1" };
  await approved(() => ex.type("note.exe", "hi", opts));
  assert.equal(calls[0].op, "type");
  assert.equal(calls[0].args.window, 77);
  assert.equal(calls[0].args.pid, 9);
  assert.deepEqual(calls[0].args.size, { width: 800, height: 600 });
  assert.equal(calls[0].args.capture_id, "cap-1");
  assert.equal(calls[0].args.opId, "op-1");
  assert.equal(calls[0].args.route, "physical");
  calls.length = 0;
  await approved(() => ex.key("note.exe", "Return", opts));
  assert.equal(calls[0].op, "key");
  assert.equal(calls[0].args.window, 77);
  assert.deepEqual(calls[0].args.size, { width: 800, height: 600 });
  calls.length = 0;
  const clickEx = makeExecutor(() => ({ ok: true, effect: "changed" }));
  await clickEx.ex.click("note.exe", [5, 6], { input: "background", window: 88, pid: 3, size: { width: 640, height: 480 }, captureId: "cap-2", opId: "op-2" });
  assert.deepEqual(clickEx.calls[0].args, { app: "note.exe", target: [5, 6], capture_id: "cap-2", window: 88, pid: 3, opId: "op-2", size: { width: 640, height: 480 }, route: "background" });
}));
