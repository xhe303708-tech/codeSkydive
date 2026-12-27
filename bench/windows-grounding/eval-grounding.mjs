// Offline grounding evaluator (ScreenSpot-style click-point-in-bbox metric).
//
// CLI:
//   node bench/windows-grounding/eval-grounding.mjs \
//     --predictions pred.jsonl --ground-truth annotations.jsonl \
//     [--out report] [--pred-space pixels|norm1000]
//
// Prediction JSONL lines: {id, point:[x,y]} or {id, x, y}. Coordinates are
// pixels by default; pass --pred-space norm1000 for 0..1000 model outputs.
//
// Exported pure functions:
//   evaluatePredictions(predictions, groundTruth, opts) -> metrics object
//   evaluateWithLocate({ samples, locateFn }) -> metrics object
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export function readJsonl(file) {
  const text = fs.readFileSync(file, "utf8").trim();
  if (!text) return [];
  return text.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
}

function pointOf(pred) {
  if (Array.isArray(pred.point)) return pred.point;
  if (typeof pred.x === "number" && typeof pred.y === "number") return [pred.x, pred.y];
  if (Array.isArray(pred.bbox)) {
    const [x1, y1, x2, y2] = pred.bbox;
    return [(x1 + x2) / 2, (y1 + y2) / 2];
  }
  return null;
}

function dist(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

function bucketSummary(entries) {
  const n = entries.length;
  if (!n) return { count: 0, correct: 0, accuracy: null, meanPixelErr: null, meanNormErr: null };
  const correct = entries.filter((e) => e.inside).length;
  const meanPixelErr = entries.reduce((s, e) => s + e.pixelErr, 0) / n;
  const meanNormErr = entries.reduce((s, e) => s + e.normErr, 0) / n;
  return { count: n, correct, accuracy: correct / n, meanPixelErr, meanNormErr };
}

// Score one prediction against one ground-truth sample.
function scoreOne(pred, gt, opts) {
  const raw = pointOf(pred);
  if (!raw) return { inside: false, pixelErr: Infinity, normErr: Infinity, malformed: true };
  const [w, h] = gt.screen_size ?? [1, 1];
  let [x, y] = raw;
  if (opts.predSpace === "norm1000") { x = (x / 1000) * w; y = (y / 1000) * h; }
  const [x1, y1, x2, y2] = gt.bbox;
  const inside = x >= x1 && x <= x2 && y >= y1 && y <= y2;
  const pixelErr = dist([x, y], gt.point);
  const normErr = pixelErr / Math.hypot(w, h);
  return { inside, pixelErr, normErr, point: [x, y] };
}

export function evaluatePredictions(predictions, groundTruth, opts = {}) {
  const predSpace = opts.predSpace ?? "pixels";
  const gtById = new Map(groundTruth.map((g) => [g.id, g]));
  const entries = [];
  const missing = [];
  for (const pred of predictions) {
    const gt = gtById.get(pred.id);
    if (!gt) { missing.push(pred.id); continue; }
    const s = scoreOne(pred, gt, { predSpace });
    entries.push({ ...s, id: pred.id, group: gt.group, language: gt.language, resolution: `${gt.screen_size[0]}x${gt.screen_size[1]}` });
  }
  const byGroup = {}, byResolution = {}, byLanguage = {};
  for (const e of entries) {
    (byGroup[e.group] ??= []).push(e);
    (byResolution[e.resolution] ??= []).push(e);
    (byLanguage[e.language] ??= []).push(e);
  }
  const summary = (map) => Object.fromEntries(Object.entries(map).map(([k, v]) => [k, bucketSummary(v)]));
  return {
    overall: bucketSummary(entries),
    byGroup: summary(byGroup),
    byResolution: summary(byResolution),
    byLanguage: summary(byLanguage),
    missing,
    evaluated: entries.length,
  };
}

// Live/adapter path: `locateFn(pngBuffer, sample)` returns [x,y] or {point:[x,y]}.
// `samples` carry the same annotation schema; image paths resolve relative to
// `imageDir` (or the sample's own directory).
export async function evaluateWithLocate({ samples, locateFn, imageDir = null, predSpace = "pixels" }) {
  const predictions = [];
  for (const sample of samples) {
    const rel = sample.image;
    const pngPath = imageDir ? path.join(imageDir, rel) : rel;
    const pngBuffer = fs.existsSync(pngPath) ? fs.readFileSync(pngPath) : null;
    const out = await locateFn(pngBuffer, sample);
    const point = Array.isArray(out) ? out : out?.point ?? out;
    predictions.push({ id: sample.id, point });
  }
  return evaluatePredictions(predictions, samples, { predSpace });
}

function fmt(n, digits = 3) { return n == null || !Number.isFinite(n) ? "—" : n.toFixed(digits); }

function markdownTable(title, sections) {
  const lines = [`### ${title}`, "", "| Bucket | Count | Correct | Accuracy | Mean px error | Mean norm error |", "|---|---:|---:|---:|---:|---:|"];
  for (const [key, s] of Object.entries(sections)) {
    lines.push(`| ${key} | ${s.count} | ${s.correct} | ${fmt(s.accuracy)} | ${fmt(s.meanPixelErr, 1)} | ${fmt(s.meanNormErr)} |`);
  }
  return lines.join("\n");
}

export function renderMarkdown(report) {
  return [
    "# Grounding evaluation report",
    "",
    `Evaluated ${report.evaluated} samples; missing predictions: ${report.missing.length}.`,
    "",
    markdownTable("Overall", { overall: report.overall }),
    "",
    markdownTable("By group", report.byGroup),
    "",
    markdownTable("By resolution", report.byResolution),
    "",
    markdownTable("By language", report.byLanguage),
    "",
  ].join("\n");
}

function parseArgs(argv) {
  const out = {};
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) out[a.slice(2)] = argv[++i];
  }
  return out;
}

// CLI entry point.
const __evalFile = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === __evalFile) {
  const args = parseArgs(process.argv);
  if (!args["predictions"] || !args["ground-truth"]) {
    console.error("usage: eval-grounding.mjs --predictions pred.jsonl --ground-truth annotations.jsonl [--out report] [--pred-space pixels|norm1000]");
    process.exit(2);
  }
  const predictions = readJsonl(args["predictions"]);
  const groundTruth = readJsonl(args["ground-truth"]);
  const report = evaluatePredictions(predictions, groundTruth, { predSpace: args["pred-space"] ?? "pixels" });
  const outDir = args.out ?? path.join(path.dirname(args["ground-truth"]), "report");
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "report.json"), JSON.stringify(report, null, 2));
  fs.writeFileSync(path.join(outDir, "report.md"), renderMarkdown(report));
  console.log(JSON.stringify({ ok: true, evaluated: report.evaluated, accuracy: report.overall.accuracy, outDir }));
}
