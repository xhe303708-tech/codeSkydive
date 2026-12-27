// Convert grounding annotations (ScreenSpot schema) into vision-LM SFT JSONL.
//
// Output formats:
//   --format norm1000  assistant `<point>x y</point>`, 0..1000 (UI-TARS/Qwen)
//   --format qwen-vl   assistant `<|box_start|>(x1,y1),(x2,y2)<|box_end|>` px
//
// Layouts:
//   --layout swift        top-level `images` list + `messages` (ms-swift)
//   --layout llamafactory `messages` only; image in user content parts
//
// Extra dataset levers:
//   --balance            interactive-first resampling (ShowUI); see balance.mjs
//   --dense              add ScreenParse dense box-list samples
//   --reflective         OpenCUA-style Observation/Reflection/Action targets
//   --from-demo <dir>    read recorder manifest produced by record-demo.mjs
//   --misses <path>      ingest corrective miss samples (import-misses.mjs)
//
// CLI:
//   node export-sft.mjs [--input a.jsonl] --out sft.jsonl [--format ..] [--layout ..]
//     [--trajectories t.jsonl] [--misses m.jsonl-or-dir] [--from-demo dir]
//     [--balance] [--interactive-text-ratio 3] [--click-cap 0.55]
//     [--dense] [--dense-mix 0.2] [--reflective] [--reflective-mix 1] [--seed 42]
//     [--keep-som]
//
// Exported pure functions: convertToSft(samples, opts), norm1000Point(sample).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadMissRecords, normalizeMisses } from "./import-misses.mjs";
import { balanceSamples } from "./balance.mjs";
import { buildDenseSamples, buildReflectiveContent } from "./reflective.mjs";
import { boxIoU } from "./resize28.mjs";
import { loadDemoSamples } from "./record-demo.mjs";
import { mulberry32 } from "./synthetic-targets.mjs";

const SYSTEM_PROMPT =
  "You are a GUI grounding assistant. You receive a desktop screenshot and an instruction. " +
  "Return the click location of the target element using the required coordinate format. " +
  "Only output the location, no extra commentary.";

export function norm1000Point(sample) {
  const [w, h] = sample.screen_size;
  const [cx, cy] = sample.point;
  return [Math.round((cx / w) * 1000), Math.round((cy / h) * 1000)];
}

// Inverse transform from an annotated/ruler-padded canvas to clean-image
// coordinates. Never fabricates: `cleanSize` is the real clean PNG size.
export function annotatedToCleanPoint(point, { annotatedSize, cleanSize, padding = [0, 0] }) {
  const [ax, ay] = point;
  const [ox, oy] = padding;
  const [aw, ah] = annotatedSize;
  const [cw, ch] = cleanSize;
  return [Math.round((ax - ox) * (cw / aw)), Math.round((ay - oy) * (ch / ah))];
}

function cleanBbox(bbox, opts) {
  const [x1, y1, x2, y2] = bbox;
  const a = annotatedToCleanPoint([x1, y1], opts);
  const b = annotatedToCleanPoint([x2, y2], opts);
  return [a[0], a[1], b[0], b[1]];
}

// Strip annotated ruler padding so labels live on the clean image (default).
// `--keep-som` preserves annotated labels for SoM-annotated training images.
function normalizeClean(sample, keepSom) {
  if (keepSom || !sample.annotatedSize) return sample;
  const opts = {
    annotatedSize: sample.annotatedSize,
    cleanSize: sample.screen_size,
    padding: sample.padding ?? [0, 0],
  };
  return { ...sample, point: annotatedToCleanPoint(sample.point, opts), bbox: cleanBbox(sample.bbox, opts) };
}

function assistantContent(sample, format) {
  if (format === "qwen-vl") {
    const [x1, y1, x2, y2] = sample.bbox;
    return `<|box_start|>(${x1},${y1}),(${x2},${y2})<|box_end|>`;
  }
  const [x, y] = norm1000Point(sample);
  return `<point>${x} ${y}</point>`;
}

function userMessage(sample) {
  const textPart = { type: "text", text: sample.instruction };
  return { role: "user", content: [{ type: "image", image: sample.image }, textPart] };
}

export function convertToSft(samples, opts = {}) {
  const { format = "norm1000", layout = "swift" } = opts;
  return samples.map((sample) => {
    const isDense = sample.actionType === "parse" && Array.isArray(sample.dense);
    const assistant = sample.reflective
      ? buildReflectiveContent(sample, opts)
      : isDense
        ? JSON.stringify(sample.dense)
        : assistantContent(sample, format);
    const messages = [
      { role: "system", content: SYSTEM_PROMPT },
      userMessage(sample),
      { role: "assistant", content: assistant },
    ];
    const record = { messages };
    if (layout === "swift") record.images = [sample.image];
    if (sample.metadata) record.metadata = sample.metadata;
    if (sample.screen_size) {
      record.canvasWidth = sample.screen_size[0];
      record.canvasHeight = sample.screen_size[1];
    }
    return record;
  });
}

function selectDeterministic(pool, keep, rng) {
  if (keep >= pool.length) return pool.slice();
  const chosen = new Set();
  while (chosen.size < keep) chosen.add(Math.floor(rng() * pool.length));
  return pool.filter((_, i) => chosen.has(i));
}

// Assemble the final sample list: clean normalization, balance, dense mix,
// reflective mix. Returns { samples, report } for the CLI summary.
export function assembleSamples(baseSamples, cli = {}) {
  const rng = mulberry32(Number(cli.seed ?? 42));
  let samples = baseSamples.map((s) => normalizeClean(s, !!cli.keepSom));
  const report = {};

  if (cli.balance) {
    const balanced = balanceSamples(samples, {
      interactiveTextRatio: Number(cli.interactiveTextRatio ?? 3),
      clickCap: Number(cli.clickCap ?? 0.55),
      seed: Number(cli.seed ?? 42),
    });
    samples = balanced.samples;
    report.balance = balanced.stats;
  }

  let densePicked = [];
  if (cli.dense) {
    const denseAll = buildDenseSamples(samples, { boxIoU });
    const denseCount = Math.round(samples.length * Number(cli.denseMix ?? 0.2));
    densePicked = selectDeterministic(denseAll, denseCount, rng);
    report.dense = { available: denseAll.length, added: densePicked.length, mix: Number(cli.denseMix ?? 0.2) };
  }

  if (cli.reflective) {
    const mix = Number(cli.reflectiveMix ?? 1);
    const picked = selectDeterministic(samples, Math.round(samples.length * mix), rng);
    const chosen = new Set(picked);
    samples = samples.map((s) => (chosen.has(s) ? { ...s, reflective: true } : s));
    report.reflective = { count: chosen.size, mix };
  }

  return { samples: [...samples, ...densePicked], report };
}

function mergeTrajectories(samples, trajectoryLines, opts) {
  const converted = convertToSft(samples, opts);
  const extra = trajectoryLines.map((line) => (line.messages ? line : convertToSft([line], opts)[0]));
  return [...converted, ...extra];
}

function readJsonl(file) {
  const text = fs.readFileSync(file, "utf8").trim();
  if (!text) return [];
  return text.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
}

function parseArgs(argv) {
  const out = {};
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const key = a.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    const next = argv[i + 1];
    if (next && !next.startsWith("--")) { out[key] = next; i++; } else { out[key] = true; }
  }
  return out;
}

const __file = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === __file) {
  const args = parseArgs(process.argv);
  if (!args["out"] || (!args["input"] && !args["misses"] && !args["from-demo"])) {
    console.error("usage: export-sft.mjs [--input a.jsonl] --out sft.jsonl [--format ..] [--layout ..] [--trajectories t.jsonl] [--misses m] [--from-demo dir] [--balance] [--dense] [--reflective] [--seed 42] [--keep-som]");
    process.exit(2);
  }
  const format = args.format ?? "norm1000";
  const layout = args.layout ?? "swift";

  const base = [];
  if (args["input"]) base.push(...readJsonl(args["input"]));
  if (args.misses) {
    const { samples: missSamples, skipped } = normalizeMisses(loadMissRecords(args.misses));
    base.push(...missSamples);
    args._misses = { accepted: missSamples.length, skipped };
  }
  if (args["from-demo"]) base.push(...loadDemoSamples(args["from-demo"]));

  const trajectories = args.trajectories ? readJsonl(args.trajectories) : [];
  const { samples, report } = assembleSamples(base, args);
  const records = mergeTrajectories(samples, trajectories, { format, layout });

  fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true });
  fs.writeFileSync(args.out, records.map((r) => JSON.stringify(r)).join("\n") + "\n");
  console.log(JSON.stringify({
    ok: true,
    records: records.length,
    misses: args._misses ?? { accepted: 0, skipped: 0 },
    ...report,
    format,
    layout,
    out: args.out,
  }));
}
