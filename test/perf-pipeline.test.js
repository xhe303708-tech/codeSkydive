import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { observeApp } from "../src/screentext.js";
import { locateLocalFirst, localGroundTargets } from "../src/local/ground-local.js";
import { planPreGlide, preGlideMsFor } from "../src/action-speed.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PNG = Buffer.from("89504e470d0a1a0a", "hex");
const readSrc = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");

function richAx() {
  return ["Window: \"App\", App: fake.exe", ...Array.from({ length: 12 }, (_, i) => `\t*${i} button Button ${i}, ID: b${i}`)].join("\n");
}

function markToken(ts = Date.now()) {
  return {
    id: "tok-perf", ts, hwnd: 42, width: 800, height: 600, contentWidth: 800, contentHeight: 600,
    sourceWidth: 800, sourceHeight: 600, cropOrigin: [0, 0], cropSourceWidth: 800, cropSourceHeight: 600,
    window: { id: 42, title: "App" },
    marks: [{ id: 7, source: "uia", control_type: "Button", label: "Save Changes", bbox: [100, 50, 120, 36], center: [160, 68] }],
  };
}

test("PERF-1: observeApp overlaps frame with AX on repeat non-thin apps (saves full frame latency)", async () => {
  let frameCalls = 0, screenTextCalls = 0;
  const x = {
    ax: async () => { await sleep(40); return richAx(); },
    screenText: async () => { screenTextCalls++; return { text: [], png: PNG }; },
    frame: async () => { frameCalls++; await sleep(40); return PNG; },
  };
  const app = "PerfApp-NonThin";
  const first = await observeApp(x, { app, screenshot: true });
  assert.equal(first.png, PNG);
  assert.equal(frameCalls, 1);
  assert.equal(screenTextCalls, 0);

  const t0 = Date.now();
  const second = await observeApp(x, { app, screenshot: true });
  const elapsed = Date.now() - t0;
  assert.equal(second.png, PNG);
  assert.equal(frameCalls, 2, "reuses concurrent preFrame: still exactly one frame capture per observe");
  assert.equal(screenTextCalls, 0);
  assert.ok(elapsed < 74, `AX(40ms) and frame(40ms) must overlap on non-thin app, took ${elapsed}ms`);
});

test("PERF-2: if cached non-thin app turns thin, screenText token still binds last (no stale frame token)", async () => {
  let call = 0, lastBound = null, screenTextCalls = 0;
  const app = "PerfApp-FlipsThin";
  const x = {
    ax: async () => (++call === 1 ? richAx() : "Window: \"Game\"\n"),
    screenText: async () => { await sleep(30); screenTextCalls++; lastBound = "shot-tok"; return { text: [{ text: "Play", x: 0, y: 0, width: 10, height: 10 }], png: PNG }; },
    frame: async () => { await sleep(50); lastBound = "preFrame-tok"; return PNG; },
    lastCaptureId: () => lastBound,
  };
  await observeApp(x, { app, screenshot: true }); // first -> non-thin, marks nonThinApps
  lastBound = null;
  const r = await observeApp(x, { app, screenshot: true }); // second -> thin, must await preFrame before screenText
  assert.equal(screenTextCalls, 1);
  assert.equal(r.capture_id, "shot-tok", "screenText capture must be the final bound token, never overwritten by preFrame");
});

test("PERF-3: locateLocalFirst never fires bogus ax/screenText IPCs and reuses <1s pre-input cached marks", async () => {
  let axCalls = 0, ocrCalls = 0, obsCalls = 0;
  const cached = markToken(Date.now());
  const x = {
    ax: async (a) => { axCalls++; throw new Error(`unexpected ax(${a})`); },
    screenText: async (a) => { ocrCalls++; throw new Error(`unexpected screenText(${a})`); },
    observeFrame: async () => { obsCalls++; return { png: PNG, token: markToken(Date.now()) }; },
    lastToken: () => cached,
    typeTarget: async () => ({ found: false, secure: false }),
    lastInputAt: Date.now() - 50, // last input happened BEFORE the cached frame -> safe to reuse
  };
  const t0 = Date.now();
  const r = await locateLocalFirst({ x, app: "Calc", description: "Save Changes button", settings: { mode: "dcc-hybrid" } });
  assert.ok(r && !r.error, `expected local hit, got ${JSON.stringify(r)}`);
  assert.equal(r.markId, 7);
  assert.deepEqual(r.point, [160, 68]);
  assert.equal(axCalls, 0, "locateLocalFirst must not call x.ax extra times");
  assert.equal(ocrCalls, 0, "locateLocalFirst must not call x.screenText extra times");
  assert.equal(obsCalls, 0, "fresh cached frame captured after last input must skip observeFrame completely");
  assert.ok(Date.now() - t0 < 50, "in-memory mark reuse completes in milliseconds");

  // After an input action (click/type), lastInputAt > token.ts -> stale cache must be refreshed.
  x.lastInputAt = cached.ts + 20;
  const r2 = await locateLocalFirst({ x, app: "Calc", description: "Save Changes button", settings: { mode: "dcc-hybrid" } });
  assert.ok(r2 && !r2.error);
  assert.equal(obsCalls, 1, "must capture a fresh frame when an input occurred after the cached frame");
});

test("PERF-4: exported localGroundTargets(x, app) passes the real app (never hardcoded default)", async () => {
  const seen = [];
  await localGroundTargets({
    ax: async (a) => { seen.push(["ax", a]); return richAx(); },
    screenText: async (a) => { seen.push(["ocr", a]); return { text: [] }; },
  }, "Calculator");
  assert.deepEqual(seen.map((s) => s[1]), ["Calculator", "Calculator"]);
  assert.ok(!seen.some(([a]) => a === undefined || a === "default"));
});

test("PERF-5: planPreGlide keeps far-click timing and shortens only already-near-target repeats", () => {
  const engine = { lastPoints: new Map() };
  const first = planPreGlide(engine, "App", [100, 100]);
  assert.equal(first.ms, preGlideMsFor(0, "balanced"));
  const near = planPreGlide(engine, "App", [105, 102]);
  assert.equal(near.ms, 24, "repeat click within 12 DIP settles in 24ms (matches C# <10px instant press)");
  const far = planPreGlide(engine, "App", [905, 502]);
  assert.equal(far.ms, preGlideMsFor(Math.hypot(800, 400), "balanced"));
});

test("PERF-6: Rust and C# hot-path source contracts stay in optimized form", () => {
  const som = readSrc("native-win/src/win/som.rs");
  const collectFn = som.slice(som.indexOf("pub fn collect_uia"), som.indexOf("/// OCR word/line boxes"));
  assert.match(collectFn, /BuildUpdatedCache\(&uia\.cache\)/);
  assert.ok(!collectFn.includes("GetCurrentPatternAs"), "SoM must not issue per-element live GetCurrentPatternAs COM calls");
  assert.ok(!collectFn.includes("FindAll("), "SoM must not run uncached FindAll(true condition)");

  const verify = readSrc("native-win/src/input/verify.rs");
  // Verification is bounded, stops at the first visible change, and runs after the input locks.
  assert.match(verify, /Sampler::Screen => &\[18, 40, 55\]/);
  assert.match(verify, /Sampler::Window => &\[20, 40\]/);
  assert.match(verify, /pub struct LateVerify/);
  assert.match(verify, /if confirmed\(self\.best\) \{\s*break;/);

  const frame = readSrc("native-win/src/win/frame.rs");
  assert.match(frame, /capture::luma_sig_of\(&source\)/);
  assert.ok(!frame.includes("window_luma_sig"), "frame capture must derive sig from source frame, not a second PrintWindow");

  const guide = readSrc("app-win/src/codeSkydive.Win/CommandBar/GuideOverlay.cs");
  const applyFn = guide.slice(guide.indexOf("void ApplyQuietVisibility()"));
  assert.match(applyFn, /hoverTimer\.Stop\(\)/);
  assert.match(applyFn, /syncTimer\.Stop\(\)/);
  assert.match(applyFn, /if \(wasHidden\) _ = SyncFromServerAsync\(\);/);
  assert.ok(!applyFn.includes("if (!hide) _ = SyncFromServerAsync()"), "unconditional Sync from ApplyQuietVisibility caused infinite HTTP loop");
});
