// Offline synthetic convention calibration: probe which coordinate convention a vision model
// actually writes, score it on synthetic targets, and persist the result to
// grounding-calibration.json. Pure Node; the live locateFn is injected, so this module never
// calls an external API on its own. Contract: docs/windows-overhaul-plan.md 6.2 / section 4.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { platform } from "../platform/index.js";
import { CONVENTIONS, modelToFrame, pointObjToFrame, tokenInfo, normalizeConvention } from "./coords.js";
import { generateCalibrationCases } from "./calibrate-png.js";

const FILE_NAME = "grounding-calibration.json";
// A point within 50 norm1000 units (5% of the 0–1000 grid) of ground truth counts as a hit.
const HIT_TOLERANCE = 50;

function calibrationPath(stateDir) {
  const dir = stateDir || platform.stateDir();
  return join(dir, FILE_NAME);
}

function readStore(stateDir) {
  try {
    const parsed = JSON.parse(readFileSync(calibrationPath(stateDir), "utf8"));
    if (parsed && typeof parsed === "object") {
      return { providers: parsed.providers ?? {}, models: parsed.models ?? {} };
    }
  } catch { /* missing/corrupt store -> empty */ }
  return { providers: {}, models: {} };
}

// Normalize a stored entry. Legacy string entries (`"gpt-x": "pixels"")` map to `{convention}`;
// object entries carry convention / maxWidth / imageMode / somMaxMarks.
function normalizeProfile(entry) {
  if (entry == null) return null;
  if (typeof entry === "string") return { convention: normalizeConvention(entry) };
  if (typeof entry !== "object") return null;
  const out = {};
  if (entry.convention) out.convention = normalizeConvention(entry.convention);
  if (entry.maxWidth != null) out.maxWidth = entry.maxWidth;
  if (entry.imageMode) out.imageMode = entry.imageMode;
  if (entry.somMaxMarks != null) out.somMaxMarks = entry.somMaxMarks;
  return Object.keys(out).length ? out : null;
}

function writeStore(store, stateDir) {
  const file = calibrationPath(stateDir);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp.${process.pid}`;
  writeFileSync(tmp, JSON.stringify(store, null, 2));
  renameSync(tmp, file);
}

// Atomically merge one provider entry into the calibration store. Existing extra fields are
// preserved; A/B-measured maxWidth/imageMode/somMaxMarks are persisted alongside the convention.
// Writers go through a .tmp.<pid> file then rename (atomic on Windows POSIX).
export function saveCalibration(providerKey, result, { stateDir } = {}) {
  const store = readStore(stateDir);
  const prev = store.providers[providerKey] && typeof store.providers[providerKey] === "object"
    ? store.providers[providerKey] : {};
  store.providers[providerKey] = {
    ...prev,
    convention: result.convention,
    accuracy: result.accuracy,
    samples: result.samples,
    testedAt: result.testedAt ?? Date.now(),
    ...(result.maxWidth != null && { maxWidth: result.maxWidth }),
    ...(result.imageMode && { imageMode: result.imageMode }),
    ...(result.somMaxMarks != null && { somMaxMarks: result.somMaxMarks }),
  };
  writeStore(store, stateDir);
  return store.providers[providerKey];
}

// Read one provider's stored entry, or null when absent / unreadable.
export function loadCalibration(providerKey, { stateDir } = {}) {
  return readStore(stateDir).providers[providerKey] ?? null;
}

// Convenience used by grounding/index.js: stored convention string, or null when none.
export function loadCalibrationConvention(providerKey, { stateDir } = {}) {
  return loadModelCalibration(null, { stateDir, providerKey })?.convention ?? null;
}

// Read a per-model profile: `{ convention, maxWidth, imageMode, somMaxMarks }` (fields present).
// Lookup order: `models[model]` -> `models[providerKey]` -> `providers[providerKey]`. Both legacy
// string entries and object entries are supported. Returns null when nothing is stored.
export function loadModelCalibration(model, { stateDir, providerKey } = {}) {
  const store = readStore(stateDir);
  for (const k of [model, providerKey]) {
    if (k == null) continue;
    const hit = normalizeProfile(store.models?.[k]);
    if (hit) return hit;
  }
  if (providerKey) return normalizeProfile(store.providers?.[providerKey]);
  return null;
}

// Persist a per-model override into `models[model]` (object entry; merges over any prior entry).
export function saveModelOverride(model, profile, { stateDir } = {}) {
  const store = readStore(stateDir);
  const parsed = normalizeProfile(profile) ?? {};
  const prev = store.models[model] && typeof store.models[model] === "object" ? store.models[model] : {};
  store.models[model] = { ...prev, ...parsed };
  writeStore(store, stateDir);
  return store.models[model];
}

// Normalize a locateFn result into a raw pair / named object plus optional overrides.
// Accepted forms:
//   [a, b]
//   { point: [a, b] }
//   { x, y }
//   { point: [a, b], convention, space }   // space: "model" | "content" | "image"
function normalizeResult(res) {
  if (res == null) return null;
  if (Array.isArray(res)) return { pair: res };
  if (Array.isArray(res.point)) return { pair: res.point, convention: res.convention, space: res.space };
  if (Number.isFinite(Number(res.x)) && Number.isFinite(Number(res.y))) {
    return { obj: { x: Number(res.x), y: Number(res.y) }, convention: res.convention, space: res.space };
  }
  return null;
}

function interpretResult(result, candidateConv, info) {
  const parsed = normalizeResult(result);
  if (!parsed) return null;
  const conv = parsed.convention ?? candidateConv;
  // space "image": coordinates are PNG pixels of the whole frame; calibration PNGs have no
  // ruler margin (contentOffset = [0,0]), so pixels map directly.
  if (parsed.space === "image") return modelToFrame(parsed.pair ?? [parsed.obj.x, parsed.obj.y], "pixels", info);
  return parsed.obj
    ? pointObjToFrame(parsed.obj, conv, info)
    : modelToFrame(parsed.pair, conv, info);
}

// calibrateConvention({ locateFn, conventions, maxCalls, priorConvention, samplesPerConv, stateDir })
//
// locateFn contract (exact, shared with Coordinator / Lane 10):
//   await locateFn(png, convention, testCase)
//     png: Buffer (synthetic calibration PNG, 1280x800, unannotated, no ruler margin)
//     convention: string, the candidate convention being tested
//     testCase: { png, targetPoint: [ux, uy], label, width, height }
//   returns one of: [a, b] | { point: [a, b] } | { x, y } |
//     { point: [a, b], convention, space } (space: "model" | "content" | "image"); null on failure.
//
// Returns { convention, accuracy, samples, testedAt, details }. Total locateFn invocations
// never exceed maxCalls (hard cap); early stop once a candidate hits accuracy >= 0.9 on >= 3 samples.
export async function calibrateConvention({
  locateFn,
  conventions = CONVENTIONS,
  maxCalls = 12,
  priorConvention = null,
  samplesPerConv = null,
  stateDir = null,
} = {}) {
  const cases = generateCalibrationCases();
  const candidates = [...new Set([...(priorConvention ? [priorConvention] : []), ...conventions])]
    .filter((c) => CONVENTIONS.includes(c));
  const budget = Math.max(1, Number(maxCalls) || 12);
  const perConv = samplesPerConv ?? Math.max(3, Math.floor(budget / candidates.length));

  let calls = 0;
  const details = [];

  for (const candidate of candidates) {
    if (calls >= budget) break;
    const info = tokenInfo({
      contentWidth: cases[0].width, contentHeight: cases[0].height,
      sourceWidth: cases[0].width, sourceHeight: cases[0].height, cropOrigin: [0, 0],
    });
    let hits = 0;
    const errors = [];
    const failures = [];
    let misses = 0;
    let samples = 0;

    for (const testCase of cases) {
      if (samples >= perConv || calls >= budget) break;
      calls += 1;
      let predicted = null;
      try {
        const result = await locateFn(testCase.png, candidate, testCase);
        predicted = interpretResult(result, candidate, info);
      } catch (e) {
        failures.push(String(e?.message ?? e));
      }
      samples += 1;
      if (!predicted) { misses += 1; continue; }
      const [ex, ey] = testCase.targetPoint;
      const err1000 = Math.hypot(
        ((predicted[0] - ex) / testCase.width) * 1000,
        ((predicted[1] - ey) / testCase.height) * 1000,
      );
      errors.push(err1000);
      if (err1000 <= HIT_TOLERANCE) hits += 1;
      // Early stop: a clearly correct convention does not need the whole sample budget.
      if (samples >= 3 && hits / samples >= 0.9) break;
    }

    const accuracy = samples ? hits / samples : 0;
    const meanAbsError = errors.length ? errors.reduce((s, e) => s + e, 0) / errors.length : null;
    details.push({ convention: candidate, accuracy, samples, hits, meanAbsError, misses, failures });
    if (accuracy >= 0.9 && samples >= 3) break;
  }

  details.sort((a, b) => b.accuracy - a.accuracy || (a.meanAbsError ?? Infinity) - (b.meanAbsError ?? Infinity));
  const best = details[0] ?? { convention: priorConvention ?? CONVENTIONS[1], accuracy: 0, samples: 0, meanAbsError: null };
  return {
    convention: best.convention,
    accuracy: best.accuracy,
    samples: best.samples,
    testedAt: Date.now(),
    details,
  };
}

// Build a locateFn backed by a Vision instance (used by the Coordinator's live CLI):
//   (png, conv, testCase) => vision.locate(png, testCase.label, { convention: conv })
export function visionLocateFn(vision) {
  return async (png, convention, testCase) => {
    // vision.locate already converts model output into uncropped frame pixels.
    const r = await vision.locate(png, testCase.label, { convention });
    return r.point ? { point: r.point, space: "image" } : null;
  };
}

// CLI entry: node src/vision/calibrate.js --provider cs --model gpt-6.3-astra --max-calls 12.
// Only the Coordinator runs this live; subagent tests call calibrateConvention with a fake fn.
export async function runCalibrationCli({ providerId, model, maxCalls = 12, locateFn, stateDir = null } = {}) {
  let fn = locateFn;
  if (!fn) {
    // Read-only dynamic wiring: build a Vision from the active provider config when available.
    // Protected config/provider modules are never edited here; any lookup failure surfaces as
    // a clear error instead of a blind live call.
    const [{ Vision }, config] = await Promise.all([
      import("./index.js"),
      import("../config.js").catch(() => null),
    ]);
    const cfg = config?.DEFAULT_PROVIDER ?? config?.loadConfig?.()?.provider;
    if (!cfg) throw new Error("calibration CLI needs an explicit locateFn or a readable provider config");
    fn = visionLocateFn(new Vision(cfg));
  }
  const result = await calibrateConvention({ locateFn: fn, maxCalls, stateDir });
  const key = `${providerId ?? "provider"}/${model ?? cfg?.model ?? "unknown"}`;
  saveCalibration(key, result, { stateDir });
  return result;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  const argv = process.argv.slice(2);
  const opt = (flag) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : null;
  };
  runCalibrationCli({
    providerId: opt("--provider"),
    model: opt("--model"),
    maxCalls: Number(opt("--max-calls") || 12),
  }).catch((e) => {
    console.error(`calibration failed: ${e.message}`);
    process.exitCode = 1;
  });
}
