// Blind convention calibration ruler: a pure-JS PNG encoder draws a 1280×800 canvas with five
// labelled markers. The probe sees only the image + label list (never the convention or true
// coords); all conventions are scored locally, zero extra model calls after the answer.
import { deflateSync } from "node:zlib";
import { readFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { writeFileAtomic } from "../atomic-file.js";

const W = 1280, H = 800;
// Marker positions as fractions; labels A–E. Train = A,B,C; held out = D,E.
const MARKERS = [[0.15, 0.22], [0.82, 0.18], [0.50, 0.50], [0.24, 0.81], [0.86, 0.77]];
export const LABELS = ["A", "B", "C", "D", "E"];
const TRAIN_IDX = [0, 1, 2];
const HELD_IDX = [3, 4];

// Qwen3-VL preprocessor (preprocessor_config.json: patch_size 16, merge_size 2, shortest 65536,
// longest 16777216): factor 32, MIN_PIXELS 65536, MAX_PIXELS 16,777,216, ratio cap 200.
const IMAGE_FACTOR = 32;
const MIN_PIXELS = 65536;
const MAX_PIXELS = 16777216;
const MAX_RATIO = 200;

// ---------- smart_resize (Qwen2.5-VL) ----------
function smartResize(w, h) {
  let wBar = Math.round(w / IMAGE_FACTOR) * IMAGE_FACTOR;
  let hBar = Math.round(h / IMAGE_FACTOR) * IMAGE_FACTOR;
  if (Math.max(hBar, wBar) / Math.min(hBar, wBar) > MAX_RATIO) {
    const ratio = Math.min(MAX_RATIO, Math.max(hBar, wBar) / Math.min(hBar, wBar));
    hBar = Math.min(hBar, wBar * ratio); wBar = Math.min(wBar, hBar * ratio);
  }
  if (hBar * wBar > MAX_PIXELS) {
    const beta = Math.sqrt((h * w) / MAX_PIXELS);
    hBar = Math.floor(h / beta / IMAGE_FACTOR) * IMAGE_FACTOR;
    wBar = Math.floor(w / beta / IMAGE_FACTOR) * IMAGE_FACTOR;
  } else if (hBar * wBar < MIN_PIXELS) {
    const beta = Math.sqrt(MIN_PIXELS / (h * w));
    hBar = Math.ceil(h * beta / IMAGE_FACTOR) * IMAGE_FACTOR;
    wBar = Math.ceil(w * beta / IMAGE_FACTOR) * IMAGE_FACTOR;
  }
  return { wBar, hBar };
}

// Candidate conventions: `toModel` pixel → reported value, `fromModel` reported value → pixel.
const CONVENTIONS = {
  norm1: { toModel: (px, py, w, h) => [px / w, py / h], fromModel: (x, y, w, h) => [x * w, y * h] },
  norm1000: { toModel: (px, py, w, h) => [(px / w) * 1000, (py / h) * 1000], fromModel: (x, y, w, h) => [(x / 1000) * w, (y / 1000) * h] },
  grid1920x1080: { toModel: (px, py, w, h) => [(px / w) * 1920, (py / h) * 1080], fromModel: (x, y, w, h) => [(x / 1920) * w, (y / 1080) * h] },
  pixels: { toModel: (px, py) => [px, py], fromModel: (x, y) => [x, y] },
  smartResizePixels: {
    toModel: (px, py, w, h) => { const { wBar, hBar } = smartResize(w, h); return [(px / w) * wBar, (py / h) * hBar]; },
    fromModel: (x, y, w, h) => { const { wBar, hBar } = smartResize(w, h); return [(x / wBar) * w, (y / hBar) * h]; },
  },
};

export const CONVENTION_NAMES = Object.keys(CONVENTIONS);

/** True pixel positions of the markers on the ruler canvas. */
export function markerPixels(w = W, h = H) {
  return MARKERS.map(([fx, fy]) => [Math.round(fx * w), Math.round(fy * h)]);
}

/** Convert a reported point back to pixels under a convention. */
export function fromModel(convention, x, y, w, h) {
  const c = CONVENTIONS[convention];
  if (!c) throw new Error(`unknown convention: ${convention}`);
  return c.fromModel(x, y, w, h);
}

/** Convert a pixel point to a convention's reported value (used by tests/calibration probes). */
export function toModel(convention, px, py, w, h) {
  const c = CONVENTIONS[convention];
  if (!c) throw new Error(`unknown convention: ${convention}`);
  return c.toModel(px, py, w, h);
}

// When two conventions map every marker within 4 px of each other (on the 1280×800 ruler the
// factor-32 smart-resize maps identically to pixels), they are indistinguishable to a probe. Keep
// one canonical name per such group; order prefers the plain pixel convention.
const CANONICAL_PREF = ["pixels", "smartResizePixels", "norm1", "norm1000", "grid1920x1080"];
function dedupeConventions(w, h) {
  const truePoints = markerPixels(w, h);
  const mappedOf = (name) => truePoints.map(([px, py]) => fromModel(name, px, py, w, h));
  const groups = [];
  for (const name of CONVENTION_NAMES) {
    const mapped = mappedOf(name);
    const group = groups.find((g) => g.mapped.every((p, i) => Math.hypot(p[0] - mapped[i][0], p[1] - mapped[i][1]) <= 4));
    if (group) {
      if (CANONICAL_PREF.indexOf(name) < CANONICAL_PREF.indexOf(group.name)) group.name = name;
    } else {
      groups.push({ name, mapped });
    }
  }
  return groups.map((g) => g.name);
}

/** Median Euclidean pixel error between reported and true points. */
function medianError(reported, truePoints, convention, w, h, labels) {
  const errs = [];
  labels.forEach((label, i) => {
    const pt = reported?.[label];
    if (!pt) return;
    const [px, py] = fromModel(convention, pt[0], pt[1], w, h);
    const [tx, ty] = truePoints[i];
    errs.push(Math.hypot(px - tx, py - ty));
  });
  if (!errs.length) return Infinity;
  errs.sort((a, b) => a - b);
  return errs[Math.floor(errs.length / 2)];
}

/**
 * Ledger room check against the overhaul-api-ledger.json shape
 * `{requests:[...], totals:{http,inference,promptTokens,completionTokens}}`. Default ceiling is 30 HTTP;
 * an explicit `cap` argument or a top-level `ledger.cap` field overrides the ceiling.
 */
export function ledgerHasRoom(ledger, cap = undefined) {
  const http = Number(ledger?.totals?.http ?? 0);
  const chosen = cap ?? ledger?.cap ?? 30;
  return http < Number(chosen);
}

/** Blind calibration; probe receives only image + labels. `reserveCall` gates cloud headroom; `cloudCallCap` defaults to 4. */
export async function calibrateConvention({ modelKey, kind, askPoint, promptTemplateHash = "", reserveCall,
  cloudCallCap = 4, w = W, h = H, cache = null, ledger = null }) {
  const truePoints = markerPixels(w, h);
  const trainLabels = TRAIN_IDX.map((i) => LABELS[i]);
  const heldLabels = HELD_IDX.map((i) => LABELS[i]);

  const room = kind === "cloud"
    ? () => (reserveCall ? reserveCall() : ledgerHasRoom(ledger))
    : () => true;
  let calls = 0;

  if (kind === "cloud" && !room()) return { ok: false, reason: "budget-exhausted", convention: null };

  const png = encodePng(w, h, drawRuler(w, h));
  const imageDataUrl = `data:image/png;base64,${png.toString("base64")}`;

  let reported = await askPoint({ imageDataUrl, labels: LABELS, promptTemplateHash });
  calls += 1;
  if (!reported || typeof reported !== "object") reported = {};
  // Fallback: one call per unparsed label, within the cloud cap.
  for (const label of LABELS) {
    if (reported[label]) continue;
    if (calls >= cloudCallCap) break;
    if (kind === "cloud" && !room()) return { ok: false, reason: "budget-exhausted", convention: null };
    const one = await askPoint({ imageDataUrl, label, promptTemplateHash });
    calls += 1;
    if (one && Array.isArray(one[label])) reported[label] = one[label];
  }

  const scored = dedupeConventions(w, h).map((convention) => ({
    convention,
    medianErrPx: medianError(reported, TRAIN_IDX.map((i) => truePoints[i]), convention, w, h, trainLabels),
    heldOutErrPx: medianError(reported, HELD_IDX.map((i) => truePoints[i]), convention, w, h, heldLabels),
  })).sort((a, b) => a.medianErrPx - b.medianErrPx);

  const best = scored[0];
  const floor = 0.04 * Math.min(w, h);
  const heldFloor = 0.06 * Math.min(w, h);
  const accepted = best && Number.isFinite(best.medianErrPx) && best.medianErrPx <= floor && best.heldOutErrPx <= heldFloor;

  const result = {
    ok: Boolean(accepted),
    convention: accepted ? best.convention : null,
    medianErrPx: best?.medianErrPx ?? null,
    heldOutErrPx: best?.heldOutErrPx ?? null,
    candidates: scored,
    calls,
    reason: accepted ? "ok" : "no convention cleared the error threshold",
  };

  if (accepted && cache) {
    const cacheKey = `${modelKey}::${promptTemplateHash}::${w}x${h}`;
    writeConventionCache(cache, cacheKey, {
      convention: best.convention, newW: w, newH: h, medianErrPx: best.medianErrPx,
      calibratedAt: new Date().toISOString(), kind,
    });
  }
  return result;
}

/** Merge one convention entry into the existing `conventions` map without clobbering other keys. */
export function writeConventionCache(cacheFile, cacheKey, entry) {
  let doc = {};
  if (cacheFile && existsSync(cacheFile)) {
    try { doc = JSON.parse(readFileSync(cacheFile, "utf8")); } catch { doc = {}; }
  }
  const conventions = { ...(doc.conventions ?? {}) };
  conventions[cacheKey] = entry;
  const next = { ...doc, conventions };
  if (cacheFile) {
    mkdirSync(dirname(cacheFile), { recursive: true });
    writeFileAtomic(cacheFile, JSON.stringify(next, null, 2));
  }
  return next;
}

// ---------- ruler drawing ----------
const BG = [245, 246, 248];
const INK = [30, 30, 34];
const GLYPHS = {
  A: [0b01110, 0b10001, 0b10001, 0b11111, 0b10001, 0b10001, 0b10001],
  B: [0b11110, 0b10001, 0b10001, 0b11110, 0b10001, 0b10001, 0b11110],
  C: [0b01111, 0b10000, 0b10000, 0b10000, 0b10000, 0b10000, 0b01111],
  D: [0b11110, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b11110],
  E: [0b11111, 0b10000, 0b10000, 0b11110, 0b10000, 0b10000, 0b11111],
};

function drawRuler(w, h) {
  const pixels = Buffer.alloc(w * h * 3);
  for (let i = 0; i < w * h; i++) { pixels[i * 3] = BG[0]; pixels[i * 3 + 1] = BG[1]; pixels[i * 3 + 2] = BG[2]; }
  MARKERS.forEach(([fx, fy], idx) => {
    const x = Math.round(fx * w), y = Math.round(fy * h);
    const plot = (px, py) => {
      if (px < 0 || py < 0 || px >= w || py >= h) return;
      const i = (py * w + px) * 3;
      pixels[i] = INK[0]; pixels[i + 1] = INK[1]; pixels[i + 2] = INK[2];
    };
    // Dark crosshair arms, then a solid ring at the center point.
    for (let d = -16; d <= 16; d++) { if (Math.abs(d) > 8) { plot(x + d, y); plot(x, y + d); } }
    for (let dy = -8; dy <= 8; dy++) for (let dx = -8; dx <= 8; dx++) {
      if (dx * dx + dy * dy <= 40) plot(x + dx, y + dy);
    }
    drawGlyph(pixels, w, LABELS[idx], x + 14, y - 6, INK);
  });
  return pixels;
}

function drawGlyph(pixels, w, label, ox, oy, ink) {
  const glyph = GLYPHS[label];
  if (!glyph) return;
  glyph.forEach((row, r) => {
    for (let c = 0; c < 5; c++) {
      if (!(row & (1 << (4 - c)))) continue;
      const x = ox + c, y = oy + r;
      if (x >= 0 && y >= 0 && x < w) {
        const i = (y * w + x) * 3;
        pixels[i] = ink[0]; pixels[i + 1] = ink[1]; pixels[i + 2] = ink[2];
      }
    }
  });
}

/** Minimal PNG encoder (zlib deflate), RGB scanlines, with the 8-byte PNG signature. */
export function encodePng(width, height, pixels) {
  const raw = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++) {
    const row = y * (1 + width * 3);
    raw[row] = 0;
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      raw[row + 1 + x * 3] = pixels[i];
      raw[row + 2 + x * 3] = pixels[i + 1];
      raw[row + 3 + x * 3] = pixels[i + 2];
    }
  }
  const idat = deflateSync(raw);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 2;
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([signature, chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", Buffer.alloc(0))]);
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}
