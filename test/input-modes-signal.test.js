// Signal plumbing through Engine.act / Engine.typeText and NativeExecutor methods down to
// NativeClient.call, plus abort/ECANCELED propagation without silent fallback.
import { test } from "node:test";
import assert from "node:assert/strict";
import { NativeExecutor } from "../src/executor/native.js";
import { Engine } from "../src/engine.js";
import { currentInputContext, runWithInputContext } from "../src/executor/input-context.js";

function makeExecutor(handler) {
  const calls = [];
  const client = { call: async (op, args, opts) => { calls.push({ op, args, opts }); return handler(op, args, opts); }, close() {} };
  const ex = new NativeExecutor({}, () => {}, {
    client, cdp: null, names: { resolve: async (a) => a }, verify: null, canvasClick: null,
    admin: { activeClient: async () => null, refresh: () => ({ enabled: false }) },
  });
  return { ex, calls };
}
const approved = (fn) => runWithInputContext({ authorize: async () => ({ allow: true }) }, fn);
const idle = { idle_ms: 5000, busy: false, game_foreground: null };

test("NativeExecutor forwards opts.signal to NativeClient.call for click/type/key/drag/scroll", async () => {
  const ctl = new AbortController();
  const { ex, calls } = makeExecutor((op, args) => {
    if (op === "idle_state") return idle;
    if (op === "click") return { ok: true, effect: "changed" };
    return { ok: true, pressed: 1 };
  });
  await ex.click("edge.exe", [1, 2], { input: "background", signal: ctl.signal });
  assert.equal(calls.at(-1).op, "click");
  assert.equal(calls.at(-1).opts.signal, ctl.signal, "click forwards signal");
  await approved(() => ex.type("note.exe", "hi", { signal: ctl.signal }));
  const typeCall = calls.filter((c) => c.op === "type").at(-1);
  assert.equal(typeCall.opts.signal, ctl.signal, "type forwards signal");
  assert.equal(calls.filter((c) => c.op === "idle_state").at(-1).opts.signal, ctl.signal, "idle probe is abortable too");
  await approved(() => ex.key("note.exe", "Return", { signal: ctl.signal }));
  assert.equal(calls.filter((c) => c.op === "key").at(-1).opts.signal, ctl.signal, "key accepts opts as 3rd arg and forwards signal");
  await approved(() => ex.drag("note.exe", [1, 2], [3, 4], { signal: ctl.signal }));
  assert.equal(calls.filter((c) => c.op === "drag").at(-1).opts.signal, ctl.signal, "drag forwards signal");
  await approved(() => ex.scroll("note.exe", [3, 4], "down", 1, { signal: ctl.signal }));
  assert.equal(calls.filter((c) => c.op === "scroll").at(-1).opts.signal, ctl.signal, "scroll forwards signal");
});

test("key(app, key, repeat, opts) forwards repeat, signal and binding options", async () => {
  const ctl = new AbortController();
  const { ex, calls } = makeExecutor((op, args) => {
    if (op === "idle_state") return idle;
    return { ok: true, pressed: 3 };
  });
  const n = await approved(() => ex.key("note.exe", "Down", 3, { signal: ctl.signal, window: 12, size: { width: 400, height: 300 }, captureId: "cap-9" }));
  assert.equal(n, 3);
  const key = calls.filter((c) => c.op === "key").at(-1);
  assert.equal(key.args.repeat, 3);
  assert.equal(key.args.window, 12);
  assert.deepEqual(key.args.size, { width: 400, height: 300 });
  assert.equal(key.args.capture_id, "cap-9");
  assert.equal(key.opts.signal, ctl.signal);
});

test("an ECANCELED failure during physical typing propagates instead of falling back to background", async () => {
  const ctl = new AbortController();
  const { ex, calls } = makeExecutor((op) => {
    if (op === "idle_state") return idle;
    if (op === "type") { ctl.abort(new Error("user stopped")); throw Object.assign(new Error("native type cancelled"), { code: "ECANCELED" }); }
    throw new Error(`unexpected fallback ${op}`);
  });
  await assert.rejects(approved(() => ex.type("note.exe", "hi", { signal: ctl.signal })), (e) => e.code === "ECANCELED");
  assert.deepEqual(calls.map((c) => `${c.op}:${c.args.route ?? "-"}`), ["idle_state:-", "type:-"], "no background type after cancellation");
});

test("abort during authorization surfaces the abort error and dispatches no system input", async () => {
  const ctl = new AbortController();
  const { ex, calls } = makeExecutor(() => { throw new Error("must not dispatch"); });
  const ctx = {
    signal: ctl.signal,
    authorize: async () => { ctl.abort(new Error("user stopped")); return { allow: false, reason: "aborted" }; },
  };
  await assert.rejects(runWithInputContext(ctx, () => ex.click("edge.exe", [1, 2], { input: "system" })), /user stopped/);
  assert.equal(calls.length, 0, "no click reached the helper");
});

test("background mode cancellation propagates from NativeClient.call", async () => {
  const ctl = new AbortController();
  const { ex, calls } = makeExecutor((op) => {
    ctl.abort(new Error("stop"));
    throw Object.assign(new Error("native click cancelled"), { code: "ECANCELED" });
  });
  await assert.rejects(ex.click("edge.exe", [1, 2], { input: "background", signal: ctl.signal }), (e) => e.code === "ECANCELED");
  assert.equal(calls.length, 1, "a cancelled background click is not retried");
});

test("Engine.act forwards signal and input overrides to click/type/key/drag/scroll", async () => {
  const calls = [];
  const x = {
    lastSize: () => null, takeLastAction: () => null,
    async click(app, target, opts) { calls.push({ kind: "click", app, target, opts }); return "ok"; },
    async type(app, text, opts) { calls.push({ kind: "type", app, text, opts }); return "ok"; },
    async key(app, key, repeat, opts) { calls.push({ kind: "key", app, key, repeat, opts, ctxSignal: currentInputContext()?.signal }); return "ok"; },
    async drag(app, from, to, opts) { calls.push({ kind: "drag", app, from, to, opts }); return "ok"; },
    async scroll(app, target, direction, pages, opts) { calls.push({ kind: "scroll", app, target, direction, pages, opts }); return "ok"; },
  };
  const engine = new Engine(x, null);
  const ctl = new AbortController();
  await engine.act("App", { click: [1, 2] }, null, { signal: ctl.signal, input: "background" });
  await engine.act("App", { type: "hi" }, null, { signal: ctl.signal, mode: "background" });
  await engine.act("App", { key: "Return" }, null, { signal: ctl.signal });
  await engine.act("App", { drag: { from: [1, 2], to: [3, 4] } }, null, { signal: ctl.signal });
  await engine.act("App", { scroll: { direction: "down", pages: 1, target: [5, 6] } }, null, { signal: ctl.signal, useSystemInput: true });
  const click = calls.find((c) => c.kind === "click");
  assert.equal(click.opts.signal, ctl.signal);
  assert.equal(click.opts.input, "background");
  const type = calls.find((c) => c.kind === "type");
  assert.equal(type.opts.signal, ctl.signal);
  assert.equal(type.opts.mode, "background");
  const key = calls.find((c) => c.kind === "key");
  assert.equal(key.ctxSignal, ctl.signal, "key runs inside an input context carrying the signal (pressKey has no opts)");
  const drag = calls.find((c) => c.kind === "drag");
  assert.equal(drag.opts.signal, ctl.signal);
  const scroll = calls.find((c) => c.kind === "scroll");
  assert.equal(scroll.opts.signal, ctl.signal);
  assert.equal(scroll.opts.useSystemInput, true);
});

test("Engine.typeText passes signal and input opts with every chunk", async () => {
  const seen = [];
  const x = { async type(app, chunk, opts) { seen.push({ app, chunk, opts }); return "ok"; } };
  const engine = new Engine(x, null, { typeChunkSize: 3 });
  const ctl = new AbortController();
  assert.equal(await engine.typeText("note.exe", "abcdefg", ctl.signal, { input: "background" }), "typed");
  assert.deepEqual(seen.map((s) => s.chunk), ["abc", "def", "g"]);
  for (const s of seen) {
    assert.equal(s.opts.signal, ctl.signal);
    assert.equal(s.opts.input, "background");
  }
});

test("Engine stops typing on an aborted signal and does not swallow the chunk error", async () => {
  const seen = [];
  const ctl = new AbortController();
  const x = { async type(app, chunk, opts) { seen.push(chunk); ctl.abort(new Error("stop typing")); throw Object.assign(new Error("native type cancelled"), { code: "ECANCELED", signal: opts?.signal }); } };
  const engine = new Engine(x, null, { typeChunkSize: 2 });
  await assert.rejects(engine.typeText("note.exe", "abcdef", ctl.signal), /native type cancelled/);
  assert.deepEqual(seen, ["ab"], "no further chunks after cancellation");
});
