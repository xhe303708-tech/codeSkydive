// Native executor bridge contract (Lane 3, plan 6.1 / 7): fake client only — no real helper
// process, no real window. Verifies token field shape, token-bound size/window on click,
// route/verify defaults, alias caching, mark passthrough, and CDP fast-null on unreachable port.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { Buffer } from "node:buffer";
import { tryImport, pick } from "./win-test-helpers.mjs";

let nativeMod = null;
let cdpMod = null;
const PENDING_NATIVE = "pending module: src/executor/native.js Lane 3 additions";

before(async () => {
  nativeMod = await tryImport("../src/executor/native.js", import.meta);
  cdpMod = await tryImport("../src/executor/cdp-dom.js", import.meta);
});

function frameReply({ id, sourceW, sourceH, win }) {
  return {
    ok: true,
    png: Buffer.alloc(128, 1).toString("base64"),
    capture_id: id,
    width: 800, height: 500,
    content_width: 720, content_height: 450, content_offset: [44, 30],
    source_width: sourceW, source_height: sourceH,
    crop_origin: [0, 0],
    sig: Array(576).fill(1),
    marks: [{ id: 1, bbox: [1, 2, 30, 20], center: [16, 12], name: "7", source: "uia" }],
    window: win,
  };
}

function makeExecutor(replyFor, deps = {}) {
  const calls = [];
  const client = {
    connected: true,
    calls,
    async call(op, args) { calls.push({ op, args }); return replyFor(op, args); },
    close() {},
    async open() {},
  };
  const names = { async resolve(app) { return app; } };
  const Native = pick(nativeMod, ["NativeExecutor", "Native"]);
  const exec = new Native({}, () => {}, { client, names, ...deps });
  return { exec, calls, client };
}

function assertToken(t) {
  for (const k of ["id", "app", "requestedApp", "window", "width", "height", "contentWidth",
    "contentHeight", "contentOffset", "sourceWidth", "sourceHeight", "cropOrigin",
    "cropSourceWidth", "cropSourceHeight", "marks", "sig"]) {
    assert.ok(Object.prototype.hasOwnProperty.call(t, k), `token.${k} present`);
  }
}

test("observeFrame builds a camelCase token with exact frame dimensions", async (t) => {
  if (!nativeMod) return t.skip(PENDING_NATIVE);
  const Native = pick(nativeMod, ["NativeExecutor", "Native"]);
  if (!Native.prototype.observeFrame) return t.skip("observeFrame pending Lane 3");
  const { exec } = makeExecutor(() => frameReply({ id: "cap-1", sourceW: 1600, sourceH: 1000, win: { id: 111, x: 10, y: 20, width: 1600, height: 1000 } }));
  const { png, token } = await exec.observeFrame("calc", {});
  assert.ok(Buffer.isBuffer(png));
  assertToken(token);
  assert.equal(token.id, "cap-1");
  assert.equal(token.app, "calc");
  assert.equal(token.requestedApp, "calc");
  assert.equal(token.sourceWidth, 1600);
  assert.equal(token.sourceHeight, 1000);
  assert.equal(token.contentWidth, 720);
  assert.equal(token.contentHeight, 450);
  assert.deepEqual(token.contentOffset, [44, 30]);
  assert.equal(token.sig.length, 576);
  assert.equal(token.marks.length, 1);
});

test("click binds size/window from the token, not a later mutable frame", async (t) => {
  if (!nativeMod) return t.skip(PENDING_NATIVE);
  const Native = pick(nativeMod, ["NativeExecutor", "Native"]);
  if (!Native.prototype.observeFrame || !Native.prototype.click) return t.skip("observeFrame/click pending Lane 3");
  let which = 0;
  const replyFor = () => (++which === 1
    ? frameReply({ id: "cap-1", sourceW: 1600, sourceH: 1000, win: { id: 111, x: 10, y: 20, width: 1600, height: 1000 } })
    : frameReply({ id: "cap-2", sourceW: 1280, sourceH: 800, win: { id: 222, x: 30, y: 40, width: 1280, height: 800 } }));
  const { exec, calls } = makeExecutor(replyFor);
  const f1 = await exec.observeFrame("app1", {});
  await exec.observeFrame("app2", {});
  await exec.click("app1", [400, 200], { token: f1.token });
  const clickCall = calls.find((c) => c.op === "click");
  assert.ok(clickCall, "click request sent");
  // Token width/height are the scaled image pixels the model saw; sourceWidth/Height stay unscaled.
  assert.deepEqual(clickCall.args.size, { width: 800, height: 500 }, "size from token1 image pixels");
  assert.equal(clickCall.args.window, 111, "window id from token1");
  // Auto input mode is background-first: the helper is asked for the background route first and
  // only a needs-focus reply (after authorization) retries the auto/system route. verify defaults true.
  assert.equal(clickCall.args.route, "background", "auto mode starts with the background route");
  assert.notEqual(clickCall.args.verify, false, "verify defaults true");
});

test("tokenId string lookup binds the same token; unchanged effect maps verified:false", async (t) => {
  if (!nativeMod) return t.skip(PENDING_NATIVE);
  const Native = pick(nativeMod, ["NativeExecutor", "Native"]);
  if (!Native.prototype.observeFrame || !Native.prototype.click) return t.skip("pending Lane 3");
  const frameR = () => frameReply({ id: "cap-9", sourceW: 1600, sourceH: 1000, win: { id: 333, x: 0, y: 0, width: 1600, height: 1000 } });
  const replyFor = (op) => (op === "click"
    ? { ok: true, effect: "unchanged", changed_ratio: 0.02, verified: false, via: "send-input", point: [100, 200] }
    : frameR());
  const { exec, calls } = makeExecutor(replyFor);
  const f = await exec.observeFrame("calc", {});
  await exec.click("calc", [400, 200], { tokenId: f.token.id });
  const c = calls2find(calls);
  assert.equal(c.args.window, 333);
  // Verified/effect/changedRatio are parsed into the last-action result metadata.
  const meta = exec.takeLastAction("calc");
  assert.equal(meta.verified, false);
  assert.equal(meta.effect, "unchanged");
  assert.equal(meta.changedRatio, 0.02);
});

function calls2find(calls) {
  const c = calls.find((x) => x.op === "click");
  assert.ok(c, "click request sent");
  return c;
}

test("resolveApp caches the browser alias; later observeFrame uses the canonical app", async (t) => {
  if (!nativeMod) return t.skip(PENDING_NATIVE);
  const Native = pick(nativeMod, ["NativeExecutor", "Native"]);
  if (!Native.prototype.resolveApp || !Native.prototype.observeFrame) return t.skip("resolveApp pending Lane 3");
  const replyFor = (op) => (op === "resolve"
    ? { ok: true, app: "msedge", name: "Microsoft Edge", pid: 123, window: 456, running: true }
    : frameReply({ id: "cap-b", sourceW: 1600, sourceH: 1000, win: { id: 456, x: 0, y: 0, width: 1600, height: 1000 } }));
  const { exec, calls } = makeExecutor(replyFor);
  const resolved = await exec.resolveApp("browser");
  assert.equal(resolved.app, "msedge");
  await exec.observeFrame("browser", {});
  const frameCall = calls.find((c) => c.op === "frame");
  assert.equal(frameCall.args.app, "msedge", "alias resolved before the frame query");
});

test("mark click passes mark through to the native click request", async (t) => {
  if (!nativeMod) return t.skip(PENDING_NATIVE);
  const Native = pick(nativeMod, ["NativeExecutor", "Native"]);
  if (!Native.prototype.click) return t.skip("click pending Lane 3");
  const { exec, calls } = makeExecutor(() => ({ ok: true, effect: "changed", via: "send-input" }));
  await exec.click("calc", { mark: 7 }, {});
  const c = calls.find((x) => x.op === "click");
  assert.equal(c.args.mark, 7);
});

test("token cache normalizes mixed-case app names; lastToken resolves case-insensitively", async (t) => {
  if (!nativeMod) return t.skip(PENDING_NATIVE);
  const { exec } = makeExecutor(() => frameReply({ id: "cap-case", sourceW: 1600, sourceH: 1000, win: { id: 111, x: 0, y: 0, width: 1600, height: 1000 } }));
  await exec.observeFrame("WeChat", {});
  assert.ok(exec.lastToken("wechat"), "lowercase lookup");
  assert.ok(exec.lastToken("WECHAT"), "uppercase lookup");
  assert.ok(exec.lastToken("WeChat"), "original-casing lookup");
});

test("explicit opts.size accepts [w,h] and wins over the token size", async (t) => {
  if (!nativeMod) return t.skip(PENDING_NATIVE);
  const replyFor = (op) => (op === "click"
    ? { ok: true, effect: "changed", via: "send-input" }
    : frameReply({ id: "cap-size", sourceW: 1600, sourceH: 1000, win: { id: 111, x: 0, y: 0, width: 1600, height: 1000 } }));
  const { exec, calls } = makeExecutor(replyFor);
  const f = await exec.observeFrame("calc", {});
  await exec.click("calc", [400, 200], { token: f.token, size: [720, 450] });
  const c = calls.find((x) => x.op === "click");
  assert.ok(c, "click request sent");
  assert.deepEqual(c.args.size, { width: 720, height: 450 }, "array size normalized and used");
  assert.equal(c.args.window, 111);
});

test("downscaled token: width/height/content* scale together; sourceWidth stays unscaled", async (t) => {
  if (!nativeMod) return t.skip(PENDING_NATIVE);
  const wide = {
    ok: true,
    png: Buffer.alloc(128, 1).toString("base64"),
    capture_id: "cap-dn",
    width: 1600, height: 1000,
    content_width: 1440, content_height: 900, content_offset: [80, 50],
    source_width: 1600, source_height: 1000,
    crop_origin: [0, 0],
    sig: Array(576).fill(1),
    marks: [],
    window: { id: 444, x: 0, y: 0, width: 1600, height: 1000 },
  };
  const scaleDown = async (png) => png; // identity: real JS downscale not needed for the token math
  const { exec, calls } = makeExecutor(() => wide, { scaleDown });
  const { token } = await exec.observeFrame("calc", { maxWidth: 800 });
  assert.equal(token.width, 800, "scaled PNG width");
  assert.equal(token.height, 500, "scaled PNG height");
  assert.equal(token.contentWidth, 720, "content width scaled with the frame");
  assert.equal(token.contentHeight, 450, "content height scaled with the frame");
  assert.equal(token.sourceWidth, 1600, "source width stays unscaled");
  assert.equal(token.sourceHeight, 1000, "source height stays unscaled");
  await exec.click("calc", [400, 200], { token });
  const c = calls.find((x) => x.op === "click");
  assert.deepEqual(c.args.size, { width: 800, height: 500 }, "click size matches scaled image dims");
  assert.equal(c.args.window, 444);
});

test("lastToken resolves through the app alias cache", async (t) => {
  if (!nativeMod) return t.skip(PENDING_NATIVE);
  const replyFor = (op) => (op === "resolve"
    ? { ok: true, app: "msedge", name: "Microsoft Edge", pid: 123, window: 456, running: true }
    : frameReply({ id: "cap-alias", sourceW: 1600, sourceH: 1000, win: { id: 456, x: 0, y: 0, width: 1600, height: 1000 } }));
  const { exec } = makeExecutor(replyFor);
  await exec.resolveApp("browser");
  await exec.observeFrame("browser", {});
  const tok = exec.lastToken("browser");
  assert.ok(tok, "alias lookup finds the cached token");
  assert.equal(tok.app, "msedge");
});

test("tryCdpAction returns null quickly against a closed local port", async (t) => {
  if (!cdpMod) return t.skip("pending module: src/executor/cdp-dom.js (Lane 3)");
  const tryCdp = pick(cdpMod, ["tryCdpAction"]);
  if (!tryCdp) return t.skip("tryCdpAction not exported");
  const srv = net.createServer();
  await new Promise((ok) => srv.listen(0, "127.0.0.1", ok));
  const port = srv.address().port;
  await new Promise((ok) => srv.close(ok));
  const t0 = Date.now();
  const out = await tryCdpActionSafe(tryCdp, "nonexistent-test-browser", { kind: "click_point", x: 10, y: 10 }, { port });
  const elapsed = Date.now() - t0;
  assert.equal(out, null);
  assert.ok(elapsed < 1500, `reached null in ${elapsed} ms`);
});

async function tryCdpActionSafe(fn, app, action, opts) {
  try { return await fn(app, action, opts); } catch { return null; }
}
