// Offline unit checks for the SOTA §2.5 upgrades: balance, dense supervision,
// clean-canvas label transform, reflective CoT, demo discretizer and manifest.
//
//   node bench/windows-grounding/test-sota-sft.mjs
//
// Pure Node ESM, no model/API/network. Invoked by test-bench.mjs as well.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { balanceSamples } from "./balance.mjs";
import { buildDenseSamples } from "./reflective.mjs";
import { boxIoU, roundTo28 } from "./resize28.mjs";
import { assembleSamples, convertToSft, annotatedToCleanPoint } from "./export-sft.mjs";
import { discretizeEvents, loadDemoSamples } from "./record-demo.mjs";

function assert(cond, msg) { if (!cond) throw new Error(`assertion failed: ${msg}`); }

function makeSample(overrides = {}) {
  return {
    image: "x.png",
    instruction: 'Click the "5" target',
    bbox: [10, 20, 40, 50],
    point: [25, 35],
    screen_size: [100, 80],
    label: "5",
    group: "button",
    ...overrides,
  };
}

function checkBalance() {
  const samples = [];
  for (let i = 0; i < 15; i++) samples.push(makeSample({ group: "button", point: [i, i] }));
  for (let i = 0; i < 10; i++) samples.push(makeSample({ group: "text", bbox: [0, i, 99, i + 10], point: [50, i + 5] }));
  for (let i = 0; i < 5; i++) samples.push(makeSample({ group: "input", bbox: [0, i, 99, 12], point: [50, i + 6], actionType: "type" }));

  const a = balanceSamples(samples, { seed: 42 });
  const b = balanceSamples(samples, { seed: 42 });
  assert(JSON.stringify(a.samples) === JSON.stringify(b.samples), "balance is seeded-deterministic");

  const ratio = a.stats.interactiveTextRatio;
  assert(ratio != null && ratio >= 2.5 && ratio <= 3.5, `interactive:text ratio ${ratio} near 3:1`);
  assert(a.stats.clickShare <= 0.57, `click share ${a.stats.clickShare} <= 0.55 (+0.02 tol)`);
  for (const s of a.samples) {
    assert(["interactive", "text"].includes(s.elementKind), "elementKind tagged");
    assert(["text-label", "icon", "input"].includes(s.targetKind), "targetKind tagged");
    assert(typeof s.actionType === "string" && s.actionType.length > 0, "actionType tagged");
  }
  return { retained: a.stats.retained, ratio: Number(ratio.toFixed(2)), clickShare: Number(a.stats.clickShare.toFixed(3)) };
}

function checkDense() {
  const dense = [
    { bbox: [10, 10, 60, 60], label: "A", role: "button" },
    { bbox: [12, 12, 58, 58], label: "B", role: "button" }, // overlaps A
    { bbox: [200, 10, 260, 60], label: "C", role: "icon" },
  ];
  const sample = makeSample({ dense, screen_size: [300, 200] });
  const [denseSample] = buildDenseSamples([sample], { boxIoU });
  assert(denseSample.dense.length === 2, "overlapping box dropped by IoU");
  for (const box of denseSample.dense) {
    const [x1, y1, x2, y2] = box.bbox;
    assert(x1 >= 0 && y1 >= 0 && x2 <= 300 && y2 <= 200, "dense bbox within canvas");
  }
  const records = convertToSft([denseSample], { format: "qwen-vl", layout: "swift" });
  const parsed = JSON.parse(records[0].messages[2].content);
  assert(Array.isArray(parsed) && parsed.length === 2, "dense assistant is JSON array");
  return { boxes: denseSample.dense.length };
}

function checkCleanCanvas() {
  // Annotated frame padded by a 44/30 ruler offset; clean PNG is 1000x667.
  const annotatedSize = [1200, 800];
  const cleanSize = [1000, 667];
  const padding = [44, 30];
  const annotatedPoint = [300, 200];
  const cleanPoint = annotatedToCleanPoint(annotatedPoint, { annotatedSize, cleanSize, padding });
  const expected = [Math.round((300 - 44) * 1000 / 1200), Math.round((200 - 30) * 667 / 800)];
  assert(JSON.stringify(cleanPoint) === JSON.stringify(expected), "inverse transform matches expected");

  const sample = makeSample({
    annotatedSize, cleanSize, padding, screen_size: cleanSize,
    point: annotatedPoint, bbox: [200, 120, 360, 260],
  });
  const { samples: cleaned } = assembleSamples([sample], {});
  assert(JSON.stringify(cleaned[0].point) === JSON.stringify(expected), "clean label == clean center, no 44/30 leak");

  const { samples: kept } = assembleSamples([sample], { keepSom: true });
  assert(JSON.stringify(kept[0].point) === JSON.stringify(annotatedPoint), "--keep-som preserves annotated label");

  const records = convertToSft(cleaned, { format: "norm1000" });
  assert(records[0].canvasWidth === cleanSize[0] && records[0].canvasHeight === cleanSize[1], "manifest canvas dims");
  return { cleanPoint };
}

function checkReflective() {
  const sample = makeSample({
    effect: "changed", changedRatio: 0.023, lastToken: "5",
    metadata: { hardNegative: { point: [90, 80] } },
  });
  const { samples } = assembleSamples([sample], { reflective: true, reflectiveMix: 1 });
  const records = convertToSft(samples, { format: "qwen-vl" });
  const content = records[0].messages[2].content;
  assert(content.includes("Observation:"), "reflective Observation section");
  assert(content.includes("Reflection & progress:"), "reflective Reflection section");
  assert(content.includes("Action:"), "reflective Action section");
  assert(content.includes("(90, 80)"), "miss-recovery cites hard-negative point");
  assert(content.includes("(25, 35)"), "reflective Action targets corrected center");
  return { reflective: 1 };
}

function checkDiscretizer() {
  const ticks = [
    { t: 0, x: 90, y: 90, buttons: 0, vk: null, vkDown: false, hwnd: 100 },
    { t: 10, x: 100, y: 100, buttons: 1, vk: null, vkDown: false, hwnd: 100 },
    { t: 20, x: 103, y: 102, buttons: 1, vk: null, vkDown: false, hwnd: 100 }, // jitter
    { t: 30, x: 103, y: 102, buttons: 0, vk: null, vkDown: false, hwnd: 100 },
    { t: 40, x: 103, y: 102, buttons: 0, vk: 65, vkDown: true, hwnd: 100 },
    { t: 50, x: 103, y: 102, buttons: 0, vk: 65, vkDown: true, hwnd: 100 }, // repeat
    { t: 60, x: 103, y: 102, buttons: 0, vk: 65, vkDown: false, hwnd: 100 },
  ];
  const steps = discretizeEvents(ticks);
  const click = steps.find((s) => s.action === "click");
  const key = steps.find((s) => s.action === "key");
  assert(click && click.x === 100 && click.y === 100, "jitter merges to one clean click");
  assert(key && key.key === 65, "key repeat collapses to one key action");
  assert(steps.filter((s) => s.action === "key").length === 1, "single key step");

  // Password-focused segment: following actions are redacted.
  const pwd = [
    { t: 0, x: 1, y: 1, buttons: 0, vk: null, vkDown: false, password: true },
    { t: 10, x: 5, y: 5, buttons: 1, vk: null, vkDown: false, password: true },
    { t: 20, x: 5, y: 5, buttons: 0, vk: null, vkDown: false, password: true },
  ];
  const pwdSteps = discretizeEvents(pwd);
  assert(pwdSteps[0].redacted === true, "password-focused click redacted");
  return { steps: steps.length };
}

function checkFromDemo() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "osd-sota-demo-"));
  try {
    const manifest = [
      { image: "frame-0000.png", width: 100, height: 80, actionType: "click", point: [25, 35], bbox: [10, 20, 40, 50], label: "5", effect: "changed", changedRatio: 0.02, redacted: false },
    ];
    fs.writeFileSync(path.join(tmp, "manifest.jsonl"), manifest.map((r) => JSON.stringify(r)).join("\n") + "\n");
    const samples = loadDemoSamples(tmp);
    assert(samples.length === 1, "manifest read back");
    const records = convertToSft(samples, { format: "norm1000" });
    assert(records[0].metadata.source === "demo", "demo metadata preserved");
    assert(records[0].canvasWidth === 100 && records[0].canvasHeight === 80, "demo canvas dims");
    return { demo: 1 };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function checkResize28() {
  assert(roundTo28(100) === 112, "roundTo28 nearest multiple of 28");
  assert(roundTo28(28) === 28, "roundTo28 floor multiple");
  return { ok: true };
}

export function runSotaSftTest() {
  return {
    balance: checkBalance(),
    dense: checkDense(),
    cleanCanvas: checkCleanCanvas(),
    reflective: checkReflective(),
    discretizer: checkDiscretizer(),
    fromDemo: checkFromDemo(),
    resize28: checkResize28(),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    console.log(JSON.stringify({ ok: true, sota: runSotaSftTest() }, null, 2));
  } catch (e) {
    console.error(e);
    process.exit(1);
  }
}
