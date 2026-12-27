// Offline contract tests for the Windows click binding, CDP scale, focus-hint latency and
// local-first locate_click wiring. Fake clients/executors only: no helper process, no live input.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cdpScale, markCaptureId, tokenBinding, tokenFor } from "../src/executor/native/click-ops.js";
import { NativeExecutor } from "../src/executor/native.js";
import { buildToken } from "../src/executor/native/token-cache.js";
import { Engine } from "../src/engine.js";
import { runWithInputContext } from "../src/executor/input-context.js";

const PNG1 = Buffer.from([1]).toString("base64");

function frameReply(over = {}) {
  return {
    ok: true, png: PNG1, capture_id: "cap-1",
    width: 1280, height: 640, content_width: 1280, content_height: 640,
    source_width: 1904, source_height: 952, crop_origin: [0, 0], crop_width: 1904, crop_height: 952,
    window: { id: 7, x: 100, y: 50, width: 1904, height: 952, title: "Edge" },
    scale: (1280 / 1904), ...over,
  };
}

function makeExecutor({ reply = (op) => (op === "frame" ? frameReply() : { ok: true }), cdp = null } = {}) {
  const calls = [];
  const client = { connected: true, async call(op, args) { calls.push({ op, args }); return reply(op, args); }, close() {} };
  const ex = new NativeExecutor({}, () => {}, { client, names: { async resolve(a) { return a; } }, verify: null, cdp });
  return { ex, calls, client };
}

test("cdpScale maps a target in image pixels and in full-source pixels to window CSS pixels", () => {
  const tok = buildToken(frameReply(), "msedge", "msedge", {});
  // 100% DPI, 1904 physical window wide, frame rendered at 1280 px: scale = 1280/1904.
  assert.ok(Math.abs(tok.scale - 1280 / 1904) < 1e-12);
  assert.ok(Math.abs(cdpScale(tok, { width: 1280 }, 1) - 1280 / 1904) < 1e-12, "image-space target");
  assert.ok(Math.abs(cdpScale(tok, { width: 1904 }, 1) - 1.0) < 1e-9, "source-space target maps 1:1 at 100% DPI");
  // 150% DPI and a downscaled 1280 px image: source 1904 physical -> 1904/1.5 CSS.
  const hidpi = { ...tok, scale: 1.5 * 1280 / 1904 };
  assert.ok(Math.abs(cdpScale(hidpi, { width: 1904 }, 1) - 1.5) < 1e-9, "source px / dpi");
  assert.ok(Math.abs(1280 / cdpScale(hidpi, { width: 1280 }, 1) - 1904 / 1.5) < 1e-9, "image px -> CSS");
  // Missing token scale keeps the legacy per-app fallback.
  assert.equal(cdpScale({}, { width: 800 }, 2), 2);
  assert.equal(cdpScale(null, null, undefined), 1);
});

test("tokenBinding prefers an explicit size, then the token's rendered image size, then the window", () => {
  const tokens = new Map();
  const tok = { id: "tok-7", hwnd: 55, width: 1280, height: 640, contentWidth: 1280, contentHeight: 640, sourceWidth: 1904, sourceHeight: 952 };
  tokens.set(tok.id, tok);
  assert.deepEqual(tokenBinding(tokens, { tokenId: "tok-7" }), { size: { width: 1280, height: 640 }, window: 55 });
  assert.deepEqual(tokenBinding(tokens, { tokenId: "tok-7", size: [1904, 952] }), { size: { width: 1904, height: 952 }, window: 55 });
  assert.deepEqual(tokenBinding(tokens, { captureId: "tok-7", token: { ...tok, hwnd: null, window: { id: 99 } } }), { size: { width: 1280, height: 640 }, window: 99 });
  assert.equal(tokenFor(tokens, { tokenId: "tok-7" }), tok);
  assert.equal(tokenBinding(tokens, { tokenId: "missing" }), null);
  assert.equal(markCaptureId({}, tok), "tok-7");
  assert.equal(markCaptureId({ captureId: "explicit" }, tok), "explicit");
});

test("buildToken carries scale and helper-reported crop dims so crop-aware transforms do not drift", () => {
  const tok = buildToken(frameReply({ crop_origin: [40, 20], crop_width: 800, crop_height: 400 }), "calc", "calc", { crop: [30, 10, 900, 500] });
  assert.equal(tok.cropOrigin[0], 40);
  assert.equal(tok.cropSourceWidth, 800, "helper-clamped crop width wins over unclamped request");
  assert.equal(tok.cropSourceHeight, 400);
  assert.ok(Math.abs(tok.scale - 1280 / 1904) < 1e-12);
});

test("a mark click sends the capture id of the frame token; stale-mark errors are not retried", async () => {
  const { ex, calls } = makeExecutor({ reply: (op) => (op === "frame" ? frameReply() : { ok: true, effect: "unknown" }) });
  const f = await ex.observeFrame("msedge", {});
  calls.length = 0;
  await ex.click("msedge", { mark: 3 }, { tokenId: f.token.id });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].op, "click");
  assert.equal(calls[0].args.mark, 3);
  assert.equal(calls[0].args.capture_id, "cap-1");
  assert.equal(calls[0].args.token, undefined);
  assert.equal("target" in calls[0].args, false);

  const stale = makeExecutor({ reply: (op) => { if (op === "click") throw new Error("native click: stale-mark: mark 3 belongs to screenshot c1; observe again"); return { ok: true }; } });
  await assert.rejects(stale.ex.click("msedge", { mark: 3 }, { tokenId: "cap-old" }), /stale-mark: mark 3/);
  assert.equal(stale.calls.filter((c) => c.op === "click").length, 1, "no blind mark retry");
});

test("a click without a token uses the rendered frame pixels the model saw, not full source pixels", async () => {
  const { ex, calls } = makeExecutor();
  await ex.observeFrame("msedge", { maxWidth: 1280 });
  await ex.click("msedge", [640, 320]);
  const click = calls.find((c) => c.op === "click");
  assert.deepEqual(click.args.size, { width: 1280, height: 640 });
  assert.equal(click.args.window, 7);
  // A coordinate click without a bound token is not snapshot-scoped; only marks carry capture_id.
  assert.equal(click.args.capture_id, undefined);
});

test("CDP gets the bound pixel ratio; an explicit physical route bypasses CDP", async () => {
  const seen = [];
  const cdp = { async tryOp(op, args, opts) { seen.push({ op, args, opts }); return op === "click" ? { ok: true, via: "cdp" } : null; } };
  const { ex, calls } = makeExecutor({ cdp });
  const f = await ex.observeFrame("msedge", { maxWidth: 1280 });
  calls.length = 0;
  assert.equal(await ex.click("msedge", [952, 476], { token: f.token, tokenId: f.token.id, size: { width: 1904, height: 952 } }), "ok");
  assert.equal(calls.filter((c) => c.op === "click").length, 0, "CDP handled the click");
  assert.ok(Math.abs(seen[0].opts.scale - 1.0) < 1e-9, "source-space agent target -> ratio 1.0 at 100% DPI");
  assert.equal(await ex.click("msedge", [640, 320], { token: f.token }), "ok");
  assert.ok(Math.abs(seen[1].opts.scale - 1280 / 1904) < 1e-12, "image-space target -> frame scale");
  assert.equal(await runWithInputContext({ authorize: async () => ({ allow: true }) }, () => ex.click("msedge", [952, 476], { token: f.token, route: "physical" })), "ok");
  assert.equal(seen.length, 2, "explicit physical route never calls CDP");
  const click = calls.find((c) => c.op === "click");
  assert.equal(click.args.route, "physical");
  assert.deepEqual(click.args.size, { width: 1280, height: 640 });
});

test("Engine.act passes drag/scroll bindings and waits for the cursor hint before a click", async () => {
  const calls = [];
  const x = {
    lastSize: () => null, takeLastAction: () => null,
    async click(app, target, opts) { calls.push({ kind: "click", app, target, opts, at: Date.now() }); return "ok"; },
    async drag(app, from, to, opts) { calls.push({ kind: "drag", app, from, to, opts }); return "ok"; },
    async scroll(app, target, direction, pages, opts) { calls.push({ kind: "scroll", app, target, direction, pages, opts }); return "ok"; },
  };
  const engine = new Engine(x, null);
  const token = { id: "tok-9", width: 640, height: 360, contentWidth: 640, contentHeight: 360, sourceWidth: 1280, sourceHeight: 720, hwnd: 55 };
  const hooks = { token, tokenId: token.id, size: { width: 1280, height: 720 }, captureId: "cap-9" };
  await engine.act("App", { click: [10, 20] }, null, hooks);
  await engine.act("App", { drag: { from: [1, 2], to: [3, 4] } }, null, hooks);
  await engine.act("App", { scroll: { direction: "down", pages: 2, target: [5, 6] } }, null, hooks);
  assert.equal(calls[0].kind, "click");
  assert.deepEqual(calls[0].opts.size, { width: 1280, height: 720 });
  assert.equal(calls[0].opts.token, token);
  const drag = calls.find((c) => c.kind === "drag");
  assert.deepEqual(drag.opts, { size: { width: 1280, height: 720 }, token, tokenId: "tok-9", captureId: "cap-9" });
  const scrolls = calls.filter((c) => c.kind === "scroll");
  assert.equal(scrolls.length, 2, "2 pages run as two one-page steps");
  assert.deepEqual(scrolls[0].opts, { size: { width: 1280, height: 720 }, token, tokenId: "tok-9", captureId: "cap-9" });

  let release;
  const gate = new Promise((r) => { release = r; });
  const hints = [];
  const y = { async click() { hints.push(["click", Date.now()]); return "ok"; }, lastSize: () => null, takeLastAction: () => null };
  const fast = new Engine(y, null);
  const pending = fast.act("App", { click: [10, 20] }, null, {
    onStep: async (s) => { await gate; }, onApproach: async () => { await gate; },
  });
  await new Promise((ok) => setTimeout(ok, 20));
  assert.equal(hints.length, 0, "the click waits for the pointer animation");
  release();
  assert.equal(await pending, "clicked");
  assert.equal(hints.length, 1);
  // A rejected HUD hint must not fail the click either.
  const z = { async click() { return "ok"; }, lastSize: () => null, takeLastAction: () => null };
  const out2 = await new Engine(z, null).act("App", { click: [1, 2] }, null, { onStep: async () => { throw new Error("hud down"); }, onApproach: async () => { throw new Error("hud down"); } });
  assert.equal(out2, "clicked");
});

test("locate_click falls back to the vision path when no local mark matches", async () => {
  const clicked = [];
  const x = {
    async frame() { return Buffer.from([1]); },
    async click(app, point, opts) { clicked.push({ app, point, opts }); return "ok"; },
  };
  const vision = { async locate() { return { point: [5, 6], size: { width: 100, height: 100 }, ms: 3 }; } };
  const out = await new Engine(x, vision).act("PlainApp", { locate_click: "settings" }, null, {});
  assert.match(out, /from vision/);
  assert.deepEqual(clicked[0].point, [5, 6]);
  assert.deepEqual(clicked[0].opts.size, { width: 100, height: 100 });
});
