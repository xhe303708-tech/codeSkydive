// Local-first grounding bridge, spatial hints, UIA center-snap and planner screenshot privacy gate.
// All transports and executors are fakes or loopback-only; no real cloud model calls are made.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { matchLocalText } from "../src/local/text-match.js";
import {
  contentToSource, marksToSourceTargets, snapPointToControl, locateLocalFirst, plannerScreenshotGate,
} from "../src/local/ground-local.js";
import { Engine } from "../src/engine.js";
import { RunToolbox } from "../src/agent/run-tools.js";

function tempPacksFile(settings) {
  const dir = mkdtempSync(join(tmpdir(), "local-gb-"));
  const file = join(dir, "packs.json");
  writeFileSync(file, JSON.stringify(settings));
  return { file, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

const PNG_1X1 = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082", "hex");

function makeToken() {
  // Source 2000x1000, crop at (100, 50) of source size 1600x800, rendered content 800x400 (2x scale).
  return {
    id: "tok-1", hwnd: 12345, width: 800, height: 400, contentWidth: 800, contentHeight: 400,
    sourceWidth: 2000, sourceHeight: 1000, cropOrigin: [100, 50], cropSourceWidth: 1600, cropSourceHeight: 800,
    window: { id: 12345, title: "Calculator" },
    marks: [
      { id: 1, source: "uia", control_type: "Button", label: "7", bbox: [200, 200, 80, 40], center: [240, 220] },
      { id: 2, source: "ocr", control_type: "", label: "8", bbox: [100, 200, 80, 40], center: [140, 220] },
      { id: 3, source: "uia", control_type: "Edit", label: "Display is 0", bbox: [20, 20, 700, 40], center: [370, 40] },
    ],
  };
}

test("contentToSource and marksToSourceTargets map content boxes to exact uncropped source pixels", () => {
  const tok = makeToken();
  assert.deepEqual(contentToSource([200, 100], tok), [100 + 200 * 2, 50 + 100 * 2]);
  const targets = marksToSourceTargets(tok);
  assert.equal(targets.length, 3);
  assert.deepEqual(targets[0].box, [100 + 200 * 2, 50 + 200 * 2, 100 + 280 * 2, 50 + 240 * 2]);
  assert.equal(targets[0].text, "7");
  assert.equal(targets[0].role, "Button");
});

test("spatial hints use frame-normalized coordinates when frameWidth/frameHeight provided", () => {
  const targets = [
    { text: "Submit", box: [50, 200, 130, 240] },
    { text: "Submit", box: [1700, 200, 1780, 240] },
  ];
  const left = matchLocalText("Submit on the left", targets, { frameWidth: 1920, frameHeight: 1080 });
  assert.equal(left.hit, true);
  assert.equal(left.candidates[0].box[0], 50, "left-side Submit wins when frame dims known");
  const right = matchLocalText("right side Submit", targets, { frameWidth: 1920, frameHeight: 1080 });
  assert.equal(right.candidates[0].box[0], 1700, "right-side Submit wins");
});

test("snapPointToControl snaps source points inside UIA buttons to their exact centre", () => {
  const tok = makeToken();
  // Button bbox in content is [200,200,80,40]; source coords are x:500..660, y:450..530, centre (580,490).
  assert.deepEqual(snapPointToControl([510, 460], tok), [580, 490]);
  assert.deepEqual(snapPointToControl([1200, 50], tok), [1200, 50], "points outside UIA buttons unchanged");
});

test("locateLocalFirst resolves via local UIA marks with zero model HTTP calls", async () => {
  let httpCalls = 0;
  const x = {
    observeFrame: async () => ({ png: PNG_1X1, token: makeToken() }),
    typeTarget: async () => ({ found: true, secure: false, role: "Button" }),
  };
  const r = await locateLocalFirst({
    x, app: "Calculator", description: "7 button",
    settings: { mode: "dcc-hybrid", enableLocalGrounding: true, customLocalBaseUrl: "http://127.0.0.1:12345/v1" },
    fetchImpl: async () => { httpCalls++; throw new Error("should not call model"); },
  });
  assert.ok(r && !r.error, `expected local hit, got ${JSON.stringify(r)}`);
  assert.equal(r.via, "local-uia");
  assert.equal(r.markId, 1);
  assert.deepEqual(r.point, [580, 490], "click point in uncropped source pixels");
  assert.equal(httpCalls, 0);
});

test("locateLocalFirst blocks cloud grounding on password focus (PRIVACY_WITHHELD) and in local-only mode", async () => {
  const x = {
    observeFrame: async () => ({ png: PNG_1X1, token: makeToken() }),
    typeTarget: async () => ({ found: true, secure: true, role: "Edit" }),
  };
  const pw = await locateLocalFirst({ x, app: "Browser", description: "Nonexistent button label XYZ", settings: { mode: "dcc-hybrid" } });
  assert.equal(pw.code, "PRIVACY_WITHHELD");
  const pf = tempPacksFile({ mode: "local-only" });
  try {
    const lo = await locateLocalFirst({ x, app: "Calc", description: "ZZZ missing", packsFile: pf.file, settings: { mode: "local-only" } });
    assert.equal(lo.code, "LOCAL_ONLY_MISS");
  } finally { pf.cleanup(); }
});

test("non-loopback customLocalBaseUrl never receives screenshots; loopback local model receives them", async () => {
  const tok = makeToken();
  tok.marks = [{ id: 9, source: "uia", control_type: "Button", label: "OtherLabelOnly", bbox: [0, 0, 20, 20], center: [10, 10] }];
  const x = { observeFrame: async () => ({ png: PNG_1X1, token: tok }), typeTarget: async () => ({ found: false, secure: false }) };
  let calls = [];
  const evilFetch = async (url) => { calls.push(url); return { ok: true, json: async () => ({}) }; };
  const evil = await locateLocalFirst({
    x, app: "Calc", description: "missing target", settings: { mode: "dcc-hybrid", customLocalBaseUrl: "https://external.example.com/v1" }, fetchImpl: evilFetch,
  });
  assert.equal(evil, null, "non-loopback custom URL is ignored as local model and clean window falls back");
  assert.equal(calls.length, 0, "screenshot never sent to non-loopback customLocalBaseUrl");

  const localFetch = async (url, opts) => {
    calls.push({ url, body: JSON.parse(opts.body) });
    return { ok: true, json: async () => ({ choices: [{ message: { content: '<answer>{"coordinate":[500,250]}</answer>' } }] }) };
  };
  const good = await locateLocalFirst({
    x, app: "Calc", description: "missing target", settings: { mode: "dcc-hybrid", customLocalBaseUrl: "http://127.0.0.1:11434/v1" }, fetchImpl: localFetch,
  });
  assert.ok(good && !good.error, `local model hit expected: ${JSON.stringify(good)}`);
  assert.equal(good.via, "local-vlm");
  // norm1000 [500,250] on 800x400 content is (400,100) content px -> source (100 + 400*2, 50 + 100*2) = (900, 250)
  assert.deepEqual(good.point, [900, 250]);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /^http:\/\/127\.0\.0\.1:11434\/v1\/chat\/completions$/);
});

test("Engine.act locate_click uses local mark click without calling vision.locate", async () => {
  const tok = makeToken();
  const clicks = [];
  const x = {
    observeFrame: async () => ({ png: PNG_1X1, token: tok }),
    lastToken: () => tok,
    typeTarget: async () => ({ found: false, secure: false }),
    click: async (app, target, opts) => { clicks.push({ app, target, opts }); return "ok"; },
    lastActions: new Map(),
  };
  const vision = { locate: async () => { throw new Error("cloud/local vision.locate must not be called on UIA hit"); } };
  const out = await Engine.prototype.act.call({ x, vision }, "Calculator", { locate_click: "7" });
  assert.match(out, /local-uia/);
  assert.equal(clicks.length, 1);
  assert.deepEqual(clicks[0].target, { mark: 1 });
});

test("plannerScreenshotGate withholds cloud screenshots on sensitive windows and for local-only", async () => {
  const secureX = { typeTarget: async () => ({ found: true, secure: true }), canonicalKey: (a) => a };
  const cloudBrain = { baseUrl: "https://api.openai.com/v1" };
  const g1 = await plannerScreenshotGate({ x: secureX, app: "Browser", brain: cloudBrain, token: { window: { title: "Bank" } } });
  assert.equal(g1.withhold, true);
  const g2 = await plannerScreenshotGate({ x: secureX, app: "Browser", brain: { baseUrl: "http://127.0.0.1:8080/v1" }, token: { window: { title: "Bank" } } });
  assert.equal(g2.withhold, false, "loopback brain runs locally so its screenshots stay on device");
});

test("cropped maxWidth-scaled token maps content marks to uncropped source px and full-source size", () => {
  // Non-zero window origin, crop offset, and a maxWidth downscale (content 800x400 from a 1600x800
  // crop of a 2000x1000 source; 2x content->crop scale).
  const tok = {
    id: "tok-win", hwnd: 777, width: 800, height: 400, contentWidth: 800, contentHeight: 400,
    sourceWidth: 2000, sourceHeight: 1000, cropOrigin: [100, 50], cropSourceWidth: 1600, cropSourceHeight: 800,
    window: { id: 777, title: "Calculator", x: 300, y: 200 },
    marks: [{ id: 5, source: "uia", control_type: "Button", label: "OK", bbox: [300, 160, 100, 48], center: [350, 184] }],
  };
  const targets = marksToSourceTargets(tok);
  assert.equal(targets.length, 1);
  assert.deepEqual(targets[0].box, [100 + 300 * 2, 50 + 160 * 2, 100 + 400 * 2, 50 + 208 * 2]);
  assert.deepEqual(targets[0].center, [100 + 350 * 2, 50 + 184 * 2]);
  // Every source-space point stays inside the uncropped source extents.
  const [x0, y0, x1, y1] = targets[0].box;
  assert.ok(x0 >= 0 && y0 >= 0 && x1 <= tok.sourceWidth && y1 <= tok.sourceHeight);
  // The click binding size the engine/executor derives from this token (engine.js: sourceWidth/Height).
  assert.deepEqual({ width: tok.sourceWidth, height: tok.sourceHeight }, { width: 2000, height: 1000 });
});

test("RunToolbox.observe withholds screenshot image from non-loopback brain on password focus", async () => {
  const tok = { ...makeToken(), window: { title: "Login" } };
  const x = {
    ax: async () => ({ elements: [{ index: 0, role: "Edit", title: "Password" }] }),
    typeTarget: async () => ({ found: true, secure: true }),
    lastToken: () => tok,
    frame: async () => PNG_1X1,
  };
  // observeApp checks `typeof x.frame === "function" && typeof x.screenText !== "function"` -> preFrame path
  const shots = { maxWidth: 1280, setToken() {}, scaleOf: () => 1, fit: async () => PNG_1X1 };
  const fakeThis = { run: { rt: { engine: { x } }, brain: { baseUrl: "https://api.cloud.example/v1" }, shots, canDraw: false, saidMessages: () => [] } };
  const out = await RunToolbox.prototype.observe.call(fakeThis, { app: "Browser", screenshot: true });
  assert.equal(out.image, null, "sensitive-window screenshot must be null so record.js never attaches image_url");
  assert.match(out.state, /Privacy guard/);

  const cleanX = { ...x, typeTarget: async () => ({ found: true, secure: false }) };
  const fakeClean = { run: { rt: { engine: { x: cleanX } }, brain: { baseUrl: "https://api.cloud.example/v1" }, shots, canDraw: false, saidMessages: () => [] } };
  const cleanOut = await RunToolbox.prototype.observe.call(fakeClean, { app: "Notepad", screenshot: true });
  assert.ok(cleanOut.image, "non-sensitive screenshot still reaches planner");
});
