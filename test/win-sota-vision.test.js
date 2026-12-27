// SOTA §2.2 Lane 5 offline tests: smartResize28, scaled/crop coordinate round-trip, computer-use
// action loop, previous_response_id / detail fallback with mocked fetch, icon IoU dedup, and the
// gated detector seam. Zero network: fetch is injected per test; no global fetch monkeypatch.
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { tmpStateDir } from "./win-test-helpers.mjs";
import {
  smartResize28, modelToFrame, frameToModel, tokenInfo, CONVENTIONS,
} from "../src/vision/coords.js";
import {
  parseComputerCalls, normalizeKey, interpolateDrag, buildComputerCallOutput,
  buildImagePart, runComputerStep, frameDisplaySize, computerPointToFrame,
} from "../src/vision/computer-use.js";
import { detectIcons, augmentMarks, boxIoU } from "../src/vision/icon-detect.js";
import { locateTarget } from "../src/vision/cascade.js";
import { loadModelCalibration, saveModelOverride, saveCalibration } from "../src/vision/calibrate.js";
import { Vision } from "../src/vision/index.js";

// --- smartResize28 -------------------------------------------------------------------------

test("smartResize28 returns positive multiples of 28, aspect preserved", () => {
  for (const [w, h] of [[1280, 800], [1024, 768], [1920, 1080], [960, 540], [300, 300]]) {
    const { width, height } = smartResize28(w, h);
    assert.equal(width % 28, 0, `w ${width}`);
    assert.equal(height % 28, 0, `h ${height}`);
    assert.ok(width >= 28 && height >= 28);
    const aspectIn = w / h;
    const aspectOut = width / height;
    assert.ok(Math.abs(aspectOut - aspectIn) < 0.06, `${w}x${h} -> ${width}x${height}`);
  }
});

// --- Coordinate mapping under downscale + crop ---------------------------------------------

const SRC = { w: 1600, h: 1000 };

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

test("scaled-token pixels maps sent-image coords to true source px", () => {
  // Node scaled the PNG to 960 wide; content_width helper stayed 1440. token.width wins.
  const token = { width: 960, height: 600, contentWidth: 1440, contentHeight: 900, sourceWidth: 1440, sourceHeight: 900, cropOrigin: [0, 0] };
  const info = tokenInfo(token);
  const center = modelToFrame([480, 300], "pixels", info);
  assert.ok(Math.abs(center[0] - 720) < 0.5 && Math.abs(center[1] - 450) < 0.5, `${center}`);
  assert.deepEqual(frameDisplaySize(token), { width: 960, height: 600 });
});

test("round-trip mapping stays <0.5 source px across maxWidths and crop", () => {
  const crop = { ox: 137, oy: 91, w: 400, h: 300 };
  for (const cw of [960, 1280, 1600]) {
    const ch = Math.round((SRC.h * cw) / SRC.w);
    const token = {
      width: cw, height: ch, contentWidth: cw, contentHeight: ch,
      sourceWidth: SRC.w, sourceHeight: SRC.h, cropOrigin: [0, 0],
    };
    const info = tokenInfo(token);
    for (const conv of CONVENTIONS) {
      for (const fx of [0.1, 0.3, 0.5, 0.9]) for (const fy of [0.2, 0.5, 0.8]) {
        const p = conv === "pixels" ? [fx * cw, fy * ch]
          : conv === "norm1" ? [fx, fy]
            : conv === "norm1000yx" ? [fy * 1000, fx * 1000] : [fx * 1000, fy * 1000];
        const f = modelToFrame(p, conv, info);
        const back = modelToFrame(frameToModel(f, conv, info), conv, info);
        assert.ok(Math.abs(back[0] - f[0]) < 0.5 && Math.abs(back[1] - f[1]) < 0.5, `${conv} ${cw}`);
      }
    }
  }
  // Cropped frame: crop [137,91] size 400x300, rendered 800x600.
  const cropToken = {
    width: 800, height: 600, contentWidth: 800, contentHeight: 600,
    sourceWidth: SRC.w, sourceHeight: SRC.h, cropOrigin: [crop.ox, crop.oy],
    cropSourceWidth: crop.w, cropSourceHeight: crop.h,
  };
  const info = tokenInfo(cropToken);
  for (const conv of CONVENTIONS) {
    const f = modelToFrame([500, 500], conv, info);
    assert.ok(f[0] >= crop.ox - 1 && f[0] <= crop.ox + crop.w + 1);
    assert.ok(f[1] >= crop.oy - 1 && f[1] <= crop.oy + crop.h + 1);
  }
});

test("computerPointToFrame converts a clean native pixel point to source px", () => {
  const token = { width: 960, height: 600, sourceWidth: 1600, sourceHeight: 1000, cropOrigin: [0, 0] };
  const p = computerPointToFrame([480, 300], token);
  assert.ok(Math.abs(p[0] - 800) < 0.5 && Math.abs(p[1] - 500) < 0.5, `${p}`);
});

// --- computer-use action parsing ----------------------------------------------------------

test("parseComputerCalls preserves actions[] order and normalizes each kind", () => {
  const item = {
    type: "computer_call", call_id: "call_1", action_id: "a1",
    actions: [
      { type: "click", x: 10, y: 20, button: "right" },
      { type: "double_click", x: 30, y: 40 },
      { type: "move", x: 50, y: 60 },
      { type: "scroll", x: 70, y: 80, scroll_amount_x: -3, scroll_amount_y: 5 },
      { type: "keypress", keys: "ctrl+c" },
      { type: "type", text: "hello" },
      { type: "wait", duration: 15000 },
      { type: "screenshot" },
    ],
  };
  const calls = parseComputerCalls(item);
  assert.equal(calls.length, 8);
  assert.equal(calls[0].kind, "click");
  assert.equal(calls[0].button, "right");
  assert.equal(calls[1].kind, "click");
  assert.equal(calls[1].count, 2);
  assert.equal(calls[2].kind, "move");
  assert.equal(calls[3].kind, "scroll");
  assert.equal(calls[3].dx, -3);
  assert.equal(calls[3].dy, 5);
  assert.deepEqual(calls[4].keys, ["Control", "c"]);
  assert.equal(calls[5].kind, "type");
  assert.equal(calls[5].text, "hello");
  assert.equal(calls[6].ms, 10000); // wait capped at 10 s
  assert.equal(calls[7].kind, "screenshot"); // capture only, no coordinates
});

test("legacy single `action` is tolerated", () => {
  const calls = parseComputerCalls({ type: "computer_call", action: { type: "click", x: 1, y: 2 } });
  assert.equal(calls[0].kind, "click");
  assert.equal(calls[0].x, 1);
});

test("keypress name mapping: CTRL/ENTER/ESC/SUPER/META/WINDOWS -> canonical", () => {
  assert.equal(normalizeKey("CTRL"), "Control");
  assert.equal(normalizeKey("Enter"), "Enter");
  assert.equal(normalizeKey("ESC"), "Escape");
  assert.equal(normalizeKey("SUPER"), "Meta");
  assert.equal(normalizeKey("META"), "Meta");
  assert.equal(normalizeKey("WINDOWS"), "Meta");
});

test("drag interpolates >=16 smooth polyline points from start to end", () => {
  const points = interpolateDrag([0, 0], [100, 50], 16);
  assert.ok(points.length >= 16);
  assert.deepEqual(points[0], [0, 0]);
  assert.deepEqual(points.at(-1), [100, 50]);
  for (const [x, y] of points) assert.ok(x >= 0 && x <= 100 && y >= 0 && y <= 50);
  const calls = parseComputerCalls({ type: "computer_call", action: { type: "drag", start_coords: [0, 0], end_coords: [100, 50] } });
  assert.equal(calls[0].points.length, 16);
});

test("buildComputerCallOutput carries detail:original; Chat part keeps detail:high", () => {
  const out = buildComputerCallOutput({ callId: "c1", pngBase64OrBuffer: Buffer.from("abc") });
  assert.equal(out.type, "computer_call_output");
  assert.equal(out.output.type, "computer_screenshot");
  assert.equal(out.output.detail, "original");
  assert.match(out.output.image_url, /^data:image\/png;base64,/);
  const part = buildImagePart(Buffer.from("abc"));
  assert.equal(part.image_url.detail, "high");
});

// --- previous_response_id / detail fallback with mocked fetch ----------------------------

const mockRes = (status, obj) => {
  const body = JSON.stringify(obj ?? {});
  return { status, ok: status >= 200 && status < 300, async text() { return body; } };
};

test("400 on previous_response_id retries once without it; capability cached per model", async () => {
  const calls = [];
  const fetchImpl = async (_url, opts) => {
    calls.push(JSON.parse(opts.body));
    if (calls.length === 1) return mockRes(400, { error: { message: "previous_response_id is not supported" } });
    return mockRes(200, { output: [] });
  };
  const r = await runComputerStep({ baseUrl: "http://host/v1", model: "m1", inputItems: [], previousResponseId: "resp_1", fetchImpl });
  assert.equal(r.degraded, true);
  assert.equal(calls.length, 2);
  assert.ok("previous_response_id" in calls[0]);
  assert.ok(!("previous_response_id" in calls[1]));
  // Cached: third call omits it without a retry round-trip.
  const r2 = await runComputerStep({ baseUrl: "http://host/v1", model: "m1", inputItems: [], previousResponseId: "resp_2", fetchImpl });
  assert.equal(calls.length, 3);
  assert.ok(!("previous_response_id" in calls[2]));
  assert.equal(r2.degraded, false);
});

test("400 on detail:original strips detail from accumulated screenshot items", async () => {
  const calls = [];
  const fetchImpl = async (_url, opts) => {
    calls.push(JSON.parse(opts.body));
    return calls.length === 1
      ? mockRes(400, { error: { message: "detail original unsupported" } })
      : mockRes(200, { output: [] });
  };
  const inputItems = [{ type: "computer_screenshot", image_url: "data:image/png;base64,AAA", detail: "original" }];
  const r = await runComputerStep({ baseUrl: "http://host/v1", model: "m2", inputItems, fetchImpl });
  assert.equal(r.degraded, true);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].input[0].detail, undefined);
});

// --- Icon detector seam & IoU dedup --------------------------------------------------------

test("boxIoU is 1 for identical boxes and 0 for disjoint", () => {
  assert.equal(boxIoU({ x: 0, y: 0, width: 10, height: 10 }, { x: 0, y: 0, width: 10, height: 10 }), 1);
  assert.equal(boxIoU({ x: 0, y: 0, width: 10, height: 10 }, { x: 50, y: 50, width: 10, height: 10 }), 0);
});

test("augmentMarks drops overlapping icons at IoU >=0.5 and appends the rest", () => {
  const marks = [{ id: 1, x: 0, y: 0, width: 10, height: 10, label: "OK" }];
  const icons = [
    { x: 1, y: 1, width: 10, height: 10, score: 0.9 }, // heavy overlap -> drop
    { x: 100, y: 100, width: 12, height: 12, score: 0.8 }, // disjoint -> keep
  ];
  const merged = augmentMarks(marks, icons, 0.5);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].source, undefined);
  assert.equal(merged[1].source, "icon");
  assert.equal(merged[1].x, 100);
});

test("detectIcons returns [] fast when disabled or weights/runtime absent; never throws", async () => {
  const t0 = Date.now();
  assert.deepEqual(await detectIcons("data:image/png;base64,AAA"), []);
  assert.ok(Date.now() - t0 < 100, "should bail out in <1 ms class latency");
  // Enabled but no injected runtime / missing weights -> [].
  assert.deepEqual(await detectIcons("x", { enabled: true, modelPath: "C:/nonexistent/model.pt" }), []);
  // Runtime throws -> [] not a rejection.
  assert.deepEqual(await detectIcons("x", { enabled: true, modelPath: "C:/nonexistent/model.pt", runtime: async () => { throw new Error("boom"); } }), []);
});

test("detectIcons uses injected runtime boxes when enabled", async () => {
  const tmp = tmpStateDir();
  try {
    const modelPath = `${tmp.dir}/model.pt`;
    writeFileSync(modelPath, "{}");
    const runtime = async () => [{ x: 5, y: 6, width: 14, height: 14, score: 0.7 }];
    const boxes = await detectIcons("x", { enabled: true, modelPath, runtime });
    assert.deepEqual(boxes, [{ x: 5, y: 6, width: 14, height: 14, score: 0.7, source: "icon" }]);
  } finally {
    tmp.cleanup();
  }
});

// --- Per-model calibration override --------------------------------------------------------

test("loadModelCalibration reads object and legacy string entries; precedence over provider config", () => {
  const tmp = tmpStateDir();
  try {
    saveModelOverride("gpt-6.3-astra", { convention: "pixels", maxWidth: 1280, imageMode: "som", somMaxMarks: 24 }, { stateDir: tmp.dir });
    const prof = loadModelCalibration("gpt-6.3-astra", { stateDir: tmp.dir });
    assert.equal(prof.convention, "pixels");
    assert.equal(prof.maxWidth, 1280);
    assert.equal(prof.imageMode, "som");
    assert.equal(prof.somMaxMarks, 24);

    // Legacy string entry under providers[providerKey].
    saveCalibration("cs/gpt-x", { convention: "norm1000", accuracy: 0.5, samples: 3 }, { stateDir: tmp.dir });
    const prof2 = loadModelCalibration("gpt-x", { providerKey: "cs/gpt-x", stateDir: tmp.dir });
    assert.equal(prof2.convention, "norm1000");

    // Hand-written string entry inside models map.
    writeFileSync(`${tmp.dir}/grounding-calibration.json`, JSON.stringify({ models: { "gpt-str": "pixels" } }));
    assert.equal(loadModelCalibration("gpt-str", { stateDir: tmp.dir }).convention, "pixels");
  } finally {
    tmp.cleanup();
  }
});

test("convention precedence: explicit > measured model calibration > provider config > default", () => {
  const tmp = tmpStateDir();
  try {
    saveModelOverride("gpt-x", { convention: "pixels" }, { stateDir: tmp.dir });
    saveCalibration("cs/gpt-x", { convention: "norm1000", accuracy: 0.33, samples: 3 }, { stateDir: tmp.dir });
    const v = new Vision({ name: "cs", baseUrl: "http://127.0.0.1:1", model: "gpt-x", convention: "norm1000" });
    const p = { name: "cs", model: "gpt-x", convention: "norm1000" };
    assert.equal(v.resolveConvention(p, { stateDir: tmp.dir }), "pixels"); // model beats provider
    assert.equal(v.resolveConvention(p, { stateDir: tmp.dir, convention: "norm1" }), "norm1"); // explicit wins
    const v2 = new Vision({ name: "cs", baseUrl: "http://127.0.0.1:1", model: "gpt-y", convention: "norm1000" });
    assert.equal(v2.resolveConvention({ name: "cs", model: "gpt-y", convention: "norm1000" }, { stateDir: tmp.dir }), "norm1000");
  } finally { tmp.cleanup(); }
});

// --- Cascade: icon-detect seam + local crop -----------------------------------------------

test("cascade: injected icon detector seeds the stage-2 crop when stage 1 finds no point", async () => {
  const token = { width: 800, height: 600, contentWidth: 800, contentHeight: 600, sourceWidth: 800, sourceHeight: 600, cropOrigin: [0, 0] };
  const x = { observeFrame: async () => ({ png: PNG, token }) };
  const stages = [];
  const locate = async (_png, meta) => { stages.push(meta.stage); return meta.stage === 1 ? null : { point: [400, 300], convention: "pixels" }; };
  const iconDetect = async () => [{ x: 360, y: 260, width: 80, height: 80, score: 0.8 }];
  const r = await locateTarget(x, "app", "the refresh icon", { locate, iconDetect, convention: "pixels" });
  assert.equal(r.stage, "cascade");
  assert.deepEqual(r.point, [400, 300]);
  assert.deepEqual(r.detail.candidate, { x: 360, y: 260, width: 80, height: 80, score: 0.8 });
  assert.deepEqual(r.detail.crop, [220, 180, 360, 240]);
  assert.deepEqual(stages, [1, 2]);
});
