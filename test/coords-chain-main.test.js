// Offline regression tests for the 7 coordinate-chain root causes audited on 2026-12-25.
// Pure Node + fakes only: no GUI windows, no real mouse input, no network or model API calls.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as realCoords from "../src/vision/coords.js";
import { coords, loadCoords } from "../src/agent/coords-link.js";
import { Shots } from "../src/agent/shots.js";
import { RunToolbox } from "../src/agent/run-tools.js";
import { Engine } from "../src/engine.js";
import { observeApp } from "../src/screentext.js";
import { frameOps } from "../src/executor/native/frame-ops.js";
import { TokenCache } from "../src/executor/native/token-cache.js";

const PNG_1X1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");

test("root cause 3: coords-link resolves real src/vision/coords.js synchronously (no stale fallback)", async () => {
  assert.equal(coords(), realCoords);
  assert.equal(await loadCoords(), realCoords);
  const tok = { width: 800, height: 600, sourceWidth: 1600, sourceHeight: 1200, cropOrigin: [400, 200], cropSourceWidth: 800, cropSourceHeight: 600 };
  const info = coords().tokenInfo(tok);
  assert.equal(info.cropOriginX, 400);
  assert.deepEqual(coords().pointObjToFrame({ x: 400, y: 300 }, "pixels", info), [800, 500]);
});

test("root cause 1: toFrame binds full source size + tokenId for zoom-crop frames (no crop-size frame rejection)", () => {
  const shots = new Shots({ convention: "pixels" });
  const token = { id: "cap-zoom", hwnd: 4242, width: 800, height: 600, sourceWidth: 1920, sourceHeight: 1080, cropOrigin: [400, 200], cropSourceWidth: 800, cropSourceHeight: 600 };
  shots.sizes.set("calc", { width: 800, height: 600 });
  shots.setToken("calc", token);
  const out = shots.toFrame("click", { app: "calc", x: 400, y: 300 }, token);
  assert.equal(out.x, 800);
  assert.equal(out.y, 500);
  assert.deepEqual(out.size, { width: 1920, height: 1080 });
  assert.equal(out.tokenId, "cap-zoom");
  // Every converted point stays inside [0, sourceWidth) x [0, sourceHeight) so coords.rs accepts it.
  assert.ok(out.x >= 0 && out.x < out.size.width && out.y >= 0 && out.y < out.size.height);
});

test("root cause 1: RunToolbox.plan reuses the exec-bound token1 instead of re-reading mutable token2", async () => {
  const tok1 = { id: "tok-1", hwnd: 111, width: 960, height: 540, sourceWidth: 1920, sourceHeight: 1080, cropSourceWidth: 1920, cropSourceHeight: 1080 };
  const tok2 = { id: "tok-2", hwnd: 222, width: 800, height: 600, sourceWidth: 1920, sourceHeight: 1080, cropOrigin: [400, 200], cropSourceWidth: 800, cropSourceHeight: 600 };
  let seenHooks = null;
  const fakeRun = {
    rt: { engine: { x: { tokenById: (id) => (id === "tok-1" ? tok1 : null), lastToken: () => tok2 }, plan: async (_p, hooks) => { seenHooks = hooks; return { ok: true, events: [], state: {}, timing: {}, total_ms: 1 }; } } },
    shots: { fit: async (_a, img) => img },
  };
  const fakeThis = { run: fakeRun, currentToken: async () => tok2, onStep: () => {} };
  await RunToolbox.prototype.plan.call(fakeThis, { app: "calc", steps: [{ click: [800, 500] }] }, new AbortController().signal, 0, null, { size: { width: 1920, height: 1080 }, tokenId: "tok-1" });
  assert.equal(seenHooks.tokenId, "tok-1");
  assert.equal(seenHooks.token.hwnd, 111);
  assert.deepEqual(seenHooks.size, { width: 1920, height: 1080 });
});

test("root cause 1b: RunToolbox.observe binds x.lastToken of the frame just shown into shots", async () => {
  const tok = { id: "obs-tok", hwnd: 55, width: 640, height: 480, sourceWidth: 1280, sourceHeight: 960 };
  const shots = new Shots({ convention: "pixels" });
  shots.encode = async (png) => png;
  const x = {
    lastToken: () => tok,
    lastBlank: () => false,
    ax: async () => "Window: \"Calc\"\n  1 button 7 at (10,10)",
    frame: async () => PNG_1X1,
  };
  const fakeThis = { run: { rt: { engine: { x } }, shots, canDraw: false, saidMessages: () => [] } };
  await RunToolbox.prototype.observe.call(fakeThis, { app: "calc", screenshot: true });
  assert.equal(shots.tokens.get("calc")?.id, "obs-tok");
});

test("root cause 2: engine locate_click binds the freshly located frame size/token, not stale hooks", async () => {
  const calls = [];
  const freshTok = { id: "fresh-tok", hwnd: 900, width: 1920, height: 1080, sourceWidth: 1920, sourceHeight: 1080 };
  const x = {
    frame: async () => PNG_1X1,
    lastToken: () => freshTok,
    click: async (app, pt, opts) => { calls.push({ app, pt, opts }); return "ok"; },
    lastActions: new Map(),
  };
  const fakeThis = { x, vision: { locate: async () => ({ point: [960, 540], size: { width: 1920, height: 1080 }, ms: 5 }) } };
  await Engine.prototype.act.call(fakeThis, "calc", { locate_click: "7 button" }, null, { token: { id: "stale-tok", hwnd: 1 }, tokenId: "stale-tok", size: { width: 600, height: 400 } });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].opts.tokenId, "fresh-tok");
  assert.deepEqual(calls[0].opts.size, { width: 1920, height: 1080 });
});

test("root causes 6+7: thin-UIA observeApp performs ONE screen capture and frameOps binds its token/capture_id", async () => {
  let opFrameCalls = 0, screenTextCalls = 0, lastOpArgs = null;
  const mapOf = () => new Map();
  const execLike = {
    canonicalKey: (a) => String(a ?? "").trim().toLowerCase(),
    appAliases: mapOf(), found: mapOf(), sizes: mapOf(), scales: mapOf(), windows: mapOf(), blanks: mapOf(), captureIds: mapOf(),
    tokens: new TokenCache(), scaleDown: async (png) => png,
    lastCaptureId(app) { return this.captureIds.get(app) ?? null; },
    op: async (op, args) => { lastOpArgs = args; if (op === "frame") opFrameCalls++; return { png: PNG_1X1.toString("base64"), width: 800, height: 600, source_width: 1600, source_height: 1200, capture_id: "cap-shot", hwnd: 77 }; },
    ...frameOps,
  };
  const fakeX = {
    ...execLike,
    resolveApp: async (app) => ({ app }),
    screenText(app, opts) { screenTextCalls++; return frameOps.capture.call(fakeX, app, true, opts?.maxWidth, opts?.format, opts?.quality); },
    ax: async () => "Window: \"CanvasApp\"\n  1 window\n  2 pane",
  };
  const out = await observeApp(fakeX, { app: "canvasapp", screenshot: true });
  assert.equal(opFrameCalls, 1, "thin-AX observation must perform exactly one helper frame capture");
  assert.equal(screenTextCalls, 1);
  assert.equal(out.png.toString("base64"), PNG_1X1.toString("base64"));
  assert.equal(fakeX.lastCaptureId("canvasapp"), "cap-shot");
  assert.equal(fakeX.lastToken("canvasapp")?.id, "cap-shot");

  lastOpArgs = null;
  await fakeX.observeFrame("canvasapp", { ocr: true, maxWidth: 800 });
  assert.equal(lastOpArgs.ocr, true, "observeFrame must forward opts.ocr to the helper frame op");

  // lastToken falls back to this.found alias when appAliases has no entry.
  fakeX.found.set("alias-name", "canonical-app");
  fakeX.tokens.put({ id: "found-tok", app: "canonical-app", width: 100, height: 100 });
  assert.equal(fakeX.lastToken("alias-name")?.id, "found-tok");
});

test("root cause 5: Rust physical_click honours hold_ms with a down/up delay wired from router_input", () => {
  const mouse = readFileSync(new URL("../native-win/src/input/mouse.rs", import.meta.url), "utf8");
  const router = readFileSync(new URL("../native-win/src/win/router_input.rs", import.meta.url), "utf8");
  assert.match(mouse, /fn physical_click\([^)]*hold_ms: u32/);
  assert.match(mouse, /Duration::from_millis\(/);
  assert.match(router, /hold_ms/);
});
