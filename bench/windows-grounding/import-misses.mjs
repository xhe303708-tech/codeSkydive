// Ingest real benchmark mis-hit records (`misses.jsonl`) produced by the
// Coordinator's Calculator / 2048 / Video physical-mouse benchmarks and turn
// them into corrective grounding SFT samples.
//
// Accepted record schema (fields may be absent; handled gracefully):
//   {
//     "ts": "ISO string",
//     "bench": "calculator" | "2048" | "video",
//     "pngPath": "<abs path to full annotated or clean frame png>",
//     "crosshairPngPath": "<abs path to crosshair overlay png>",
//     "intendedTarget": { "bbox": [x, y, w, h], "center": [cx, cy], "label": "5" },
//     "actualPoint": [ax, ay],
//     "space": "source" | "screen",
//     "screenOrigin": [sx, sy],
//     "imageWidth": W, "imageHeight": H,
//     "convention": "norm1000"
//   }
//
// Coordinate notes:
//   - `intendedTarget.bbox` is `[x, y, w, h]`, not `[x1, y1, x2, y2]`.
//   - `space: "screen"` coordinates are screen coordinates and are shifted by
//     `screenOrigin` back into frame coordinates; `space: "source"` (default)
//     is already frame-relative.
//   - Image dimensions are never fabricated: use `imageWidth`/`imageHeight`
//     when present, otherwise read the real PNG IHDR. Records whose PNG file
//     is missing, or whose dimensions cannot be determined, are skipped and
//     counted in `skipped`.
//
// The mis-clicked `actualPoint` is carried only as optional hard-negative
// metadata; it is never used as the training answer.
import fs from "node:fs";
import path from "node:path";
import { readPngSize } from "./png-encode.mjs";

function readJsonl(file) {
  const text = fs.readFileSync(file, "utf8").trim();
  if (!text) return [];
  return text.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
}

// Load misses records from a single `.jsonl` file or a directory of them.
export function loadMissRecords(missesPath) {
  if (!missesPath) return [];
  let st;
  try {
    st = fs.statSync(missesPath);
  } catch {
    return [];
  }
  if (st.isDirectory()) {
    return fs
      .readdirSync(missesPath)
      .filter((f) => f.endsWith(".jsonl"))
      .sort()
      .flatMap((f) => readJsonl(path.join(missesPath, f)));
  }
  return readJsonl(missesPath);
}

function shift(pt, origin, space) {
  if (space === "screen") return [pt[0] - origin[0], pt[1] - origin[1]];
  return [pt[0], pt[1]];
}

// Normalize one miss record into an annotation-like sample. Returns null when
// the record must be skipped (missing image, undetermined dimensions, or an
// incomplete intended target).
export function normalizeMissRecord(record) {
  const target = record && record.intendedTarget;
  if (!target || !Array.isArray(target.bbox) || target.bbox.length !== 4) return null;

  const pngPath = record.pngPath;
  const imageExists = !!pngPath && fs.existsSync(pngPath);

  let width = record.imageWidth;
  let height = record.imageHeight;
  if ((!width || !height) && imageExists) {
    const size = readPngSize(fs.readFileSync(pngPath));
    if (size) {
      width = width ?? size.width;
      height = height ?? size.height;
    }
  }
  if (!width || !height) return null; // cannot scale without real dimensions
  if (!imageExists) return null; // skip records whose PNG file is missing

  const origin = Array.isArray(record.screenOrigin) && record.screenOrigin.length === 2
    ? record.screenOrigin
    : [0, 0];
  const space = record.space === "screen" ? "screen" : "source";

  const [x, y, w, h] = target.bbox;
  const center = Array.isArray(target.center) && target.center.length === 2
    ? target.center
    : [x + w / 2, y + h / 2];

  const [x1, y1] = shift([x, y], origin, space);
  const [x2, y2] = shift([x + w, y + h], origin, space);
  const [cx, cy] = shift(center, origin, space);

  const actual = Array.isArray(record.actualPoint) && record.actualPoint.length === 2
    ? shift(record.actualPoint, origin, space)
    : null;

  const label = target.label || "target";
  const metadata = {
    source: "miss",
    bench: record.bench ?? null,
    ts: record.ts ?? null,
    crosshairPngPath: record.crosshairPngPath ?? null,
    hardNegative: actual ? { point: [Math.round(actual[0]), Math.round(actual[1])] } : null,
  };

  return {
    image: pngPath,
    instruction: `Click the "${label}" target`,
    bbox: [Math.round(x1), Math.round(y1), Math.round(x2), Math.round(y2)],
    point: [Math.round(cx), Math.round(cy)],
    screen_size: [width, height],
    label,
    metadata,
  };
}

// Convert miss records to normalized samples. Returns accepted samples and
// the number of skipped records; conversion to SFT messages happens in the
// exporter so the existing format/layout rules apply unchanged.
export function normalizeMisses(records) {
  const samples = [];
  let skipped = 0;
  for (const record of records) {
    const sample = normalizeMissRecord(record);
    if (sample) samples.push(sample);
    else skipped += 1;
  }
  return { samples, skipped };
}
