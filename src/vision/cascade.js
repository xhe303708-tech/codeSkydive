// Coarse-to-fine grounding: full-frame locate, then an optional magnified second-stage crop.
// Conversion goes through coords.js so every stage lands in uncropped source pixels. Failure
// results carry `code`/`retryable` in detail: ok | som | aborted | observe-failed |
// locate-failed | no-point (SOTA §2.2.3).
import { imageSize } from "./grounding.js";
import {
  buildFrameInfo, modelToFrame, pointObjToFrame, normalizeConvention, tokenInfo,
} from "./coords.js";

// Targets that tend to be small or ambiguous: worth a cascade zoom even when stage 1 looks fine.
const SMALL_KEYWORDS = /icon|图标|小图标|button|按钮|corner|角|checkbox|复选|switch|开关|link|链接|menu item|菜单项/i;
const UNCERTAIN = /unsure|uncertain|not sure|unclear|guess|approximate|不确定|大概/i;
const SMALL_BOX = 28; // px: targets smaller than ~28x28 get the zoom crop (SOTA §2.2.3)

const round1 = (v) => Math.round(v * 10) / 10;
const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), Math.max(lo, hi));

function bboxParts(bbox) {
  if (!bbox) return null;
  return bbox.length ? [bbox[0], bbox[1], bbox[2], bbox[3]]
    : [bbox.x, bbox.y, bbox.width, bbox.height];
}

function bboxSmall(bbox) {
  const [, , w, h] = bboxParts(bbox) ?? [];
  return Number.isFinite(w) && Number.isFinite(h) && w < SMALL_BOX && h < SMALL_BOX;
}

function inBbox(point, bbox) {
  const [x, y, w, h] = bboxParts(bbox) ?? [];
  if (!Number.isFinite(w)) return true;
  const [px, py] = point;
  return px >= x && px <= x + w && py >= y && py <= y + h;
}

function boxCenter(box) {
  const [x, y, w, h] = bboxParts(box) ?? [];
  if (!Number.isFinite(w)) return null;
  return [x + w / 2, y + h / 2];
}

function makeSynthToken(size) {
  return {
    width: size.width, height: size.height,
    contentWidth: size.width, contentHeight: size.height,
    sourceWidth: size.width, sourceHeight: size.height,
    cropOrigin: [0, 0],
  };
}

// Obtain a frame. Prefer Lane 3's observeFrame (returns { png, token }); fall back to the legacy
// frame(buf) API and synthesize a full-frame token when observeFrame is unavailable.
async function obtainFrame(x, app, observeOpts) {
  if (typeof x.observeFrame === "function") return x.observeFrame(app, observeOpts);
  const buf = await x.frame(app, observeOpts);
  const size = imageSize(buf) ?? { width: 0, height: 0 };
  return { png: buf, token: makeSynthToken(size) };
}

// Normalize a locate hook result into a raw pair / named object plus optional overrides.
function normalizeHookResult(res) {
  if (res == null) return null;
  if (Array.isArray(res)) return { pair: res };
  if (Array.isArray(res.point)) return { pair: res.point, convention: res.convention, space: res.space, mark: res.mark };
  if (Number.isFinite(Number(res.x)) && Number.isFinite(Number(res.y))) {
    return { obj: { x: Number(res.x), y: Number(res.y) }, convention: res.convention, space: res.space, mark: res.mark };
  }
  // Mark-only resolution (local SoM/UIA/OCR stage found a badge but no coordinate).
  if (Number.isFinite(Number(res.mark))) return { mark: Number(res.mark) };
  return null;
}

// Convert a normalized hook result to uncropped source pixels.
// space:
//   "model" | "content" (default): coordinates are in the model convention relative to content.
//   "image": coordinates are whole-PNG pixels; subtract the ruler content offset first.
function toSource(parsed, conv, info, meta) {
  if (!parsed || (!parsed.pair && !parsed.obj)) return null;
  const useConv = normalizeConvention(parsed.convention ?? conv);
  if (parsed.space === "image") {
    let [a, b] = parsed.pair ?? [parsed.obj.x, parsed.obj.y];
    if (meta.contentOffset) { a -= meta.contentOffset[0]; b -= meta.contentOffset[1]; }
    return modelToFrame([a, b], "pixels", info);
  }
  return parsed.obj
    ? pointObjToFrame(parsed.obj, useConv, info)
    : modelToFrame(parsed.pair, useConv, info);
}

function inBounds(point, info) {
  const [ux, uy] = point;
  return Number.isFinite(ux) && Number.isFinite(uy)
    && ux >= 0 && uy >= 0 && ux <= (info.sourceWidth ?? info.contentWidth) && uy <= (info.sourceHeight ?? info.contentHeight);
}

// locateTarget(x, app, description, opts = {})
// -> { point: [ux, uy] | null, mark: number | null, size: {width, height} | null, stage, calls, detail }
//
// opts:
//   locate        optional async hook `(imageBuffer, meta) => pointResult`. When omitted, a
//                 Vision instance (opts.vision, or built from opts.providerCfg) does the locate.
//                 The hook may do local SoM/UIA/OCR resolution first and fall back to an LLM
//                 answer; returning `{ mark: id }` resolves the target by badge without a point.
//   cascade       enable stage 2 crop (default true)
//   annotate      send rulers/SoM annotation when observeFrame supports it (default true)
//   som           include SoM badges on stage 1 (default true)
//   cropSize      [w, h] of the stage-2 crop in source pixels (default [360, 240])
//   signal        AbortSignal
//   maxCalls      hard cap on locate invocations (default 3)
//   maxWidth      stage-1 rendered content width (default 1280)
//   forceCascade  always run stage 2 when budget allows
//   alwaysCascade alias of forceCascade
//   convention    explicit convention override for both stages
//
// opts.locate hook result contract: one of
//   [a, b]
//   { point: [a, b] }
//   { x, y }
//   { point: [a, b], convention, space, mark }
//   { mark: id }
// space: "model" | "content" | "image" (see toSource). `meta` passed to the hook:
//   { width, height, token, contentOffset, contentWidth, contentHeight, convention, stage, crop, description }
export async function locateTarget(x, app, description, opts = {}) {
  const {
    cascade = true, annotate = true, som = true,
    cropSize = [360, 240], signal, maxWidth = 1280,
    forceCascade = false, alwaysCascade = false, convention, locate,
    vision, providerCfg, fallback,
    targetBbox, effect, confidence, icon, iconDetect, somMaxMarks,
  } = opts;

  // Accuracy-first policy (SOTA §2.2.3): icon/unlabeled targets, sub-28px boxes, low-confidence
  // text and previous no-effect clicks earn the local zoom crop; small icons may use 4 calls.
  const iconTarget = icon === true || SMALL_KEYWORDS.test(description ?? "") || bboxSmall(targetBbox);
  const budget = opts.maxCalls ?? (iconTarget ? 4 : 3);
  let calls = 0;
  const conv = normalizeConvention(convention ?? "norm1000");

  const makeResult = (stage, point, extra = {}) => ({
    point,
    mark: extra.mark ?? null,
    size: extra.size ?? null,
    stage,
    calls,
    detail: {
      description,
      crop: extra.crop ?? null,
      candidate: extra.candidate ?? null,
      reason: extra.reason ?? "",
      code: extra.code ?? "ok",
      retryable: !!extra.retryable,
    },
  });

  const aborted = () => signal?.aborted === true;

  const runLocate = async (png, meta) => {
    if (calls >= budget) return null;
    calls += 1;
    if (locate) return locate(png, meta);
    // Default Vision-backed locate. Resolved lazily so a missing provider config never crashes
    // cascade setup; the throw propagates to the stage handler, which records it as retryable.
    const { Vision } = await import("./index.js");
    const v = vision ?? new Vision(providerCfg, { fallback });
    const r = await v.locate(png, meta.description, { convention: meta.convention, signal, meta });
    return r.point ? { point: r.point, convention: r.convention, mark: r.mark } : null;
  };

  if (aborted()) return makeResult("fallback", null, { reason: "aborted", code: "aborted", retryable: false });
  // Local-first: an unambiguous local UIA/OCR match (contract v2 §6.2) resolves the target before any cloud grounding call.
  if (typeof opts.localMatch === "function") { const hit = await opts.localMatch(description, { app }).catch(() => null); if (hit?.point) return makeResult("local", hit.point, { size: hit.size ?? null, candidate: hit.box ?? null, reason: hit.source ?? "local match", code: "ok", retryable: false }); }

  // Stage 1: full frame with rulers (+ optional SoM badges).
  let stage1;
  try {
    stage1 = await obtainFrame(x, app, {
      maxWidth,
      annotate: annotate ? { rulers: true, som: som !== false, max_marks: somMaxMarks ?? 80 } : undefined,
    });
  } catch (e) {
    return makeResult("fallback", null, { reason: String(e?.message ?? e), code: "observe-failed", retryable: true });
  }

  const token = stage1.token;
  const info1 = tokenInfo(token);
  const sourceSize = { width: token.sourceWidth ?? token.contentWidth, height: token.sourceHeight ?? token.contentHeight };
  const meta1 = {
    width: token.width, height: token.height, token,
    contentOffset: token.contentOffset ?? [0, 0],
    contentWidth: token.contentWidth, contentHeight: token.contentHeight,
    convention: conv, stage: 1, crop: null, description,
  };

  let parsed1 = null;
  let point1 = null;
  let locateErr = null;
  try {
    parsed1 = normalizeHookResult(await runLocate(stage1.png, meta1));
    if (parsed1) point1 = toSource(parsed1, conv, info1, meta1);
  } catch (e) {
    locateErr = String(e?.message ?? e);
  }
  const valid1 = point1 && inBounds(point1, info1);
  const mark1 = parsed1?.mark ?? null;

  // Icon-detect fallback: when local SoM/UIA/OCR found no candidate on a custom-rendered surface,
  // the injected detector (MIT icon_detect_v3 only) supplies a best candidate box to crop.
  let detected = null;
  if (!valid1 && mark1 == null && typeof iconDetect === "function") {
    const boxes = await iconDetect(stage1.png, token, meta1).catch(() => null);
    if (Array.isArray(boxes) && boxes.length) detected = boxes[0];
  }

  // Mark-only resolution: local SoM/UIA/OCR stage found a badge but no coordinate.
  if (!valid1 && mark1 != null) {
    return makeResult("som", null, { mark: mark1, size: sourceSize, reason: "resolved by SoM mark", code: "som", retryable: false });
  }
  if (locateErr) {
    return makeResult("fallback", null, { size: sourceSize, reason: locateErr, code: "locate-failed", retryable: true });
  }

  const lowConfidence = (confidence != null && Number(confidence) < 0.5) || UNCERTAIN.test(description ?? "");
  const priorMiss = effect === "none" || effect === "unchanged";
  const outsideBbox = valid1 && targetBbox && !inBbox(point1, targetBbox);
  // A first point outside the candidate bbox always earns one local crop re-grounding.
  const wantCascade = cascade && calls < budget && (
    forceCascade || alwaysCascade || !valid1 || iconTarget || lowConfidence || priorMiss || outsideBbox
  );

  if (!wantCascade) {
    if (!valid1) {
      return makeResult("fallback", null, { size: sourceSize, reason: "no usable coordinate from model", code: "no-point", retryable: false });
    }
    return makeResult("direct", point1, { mark: mark1, size: sourceSize, reason: "stage-1 point", code: "ok", retryable: false });
  }

  // Stage 2: magnified crop centred on the coarse point, or the detected icon box if stage 1
  // produced no coordinate; clamped to the source bounds.
  const sw = sourceSize.width;
  const sh = sourceSize.height;
  const coarse = valid1 ? point1 : boxCenter(detected);
  const [px, py] = coarse ?? [sw / 2, sh / 2];
  const w = Math.min(cropSize[0], sw);
  const h = Math.min(cropSize[1], sh);
  const x0 = clamp(px - w / 2, 0, Math.max(0, sw - w));
  const y0 = clamp(py - h / 2, 0, Math.max(0, sh - h));
  const crop = [round1(x0), round1(y0), w, h];

  let stage2;
  try {
    stage2 = await obtainFrame(x, app, {
      crop,
      maxWidth: Math.min(w * 2, 720),
      annotate: { rulers: true, som: false, crosshair: valid1 ? point1 : undefined },
    });
  } catch (e) {
    return makeResult(valid1 ? "direct" : "fallback", valid1 ? point1 : null, {
      size: sourceSize, crop: null, reason: `stage-2 observe failed: ${e?.message ?? e}`, code: "observe-failed", retryable: true,
    });
  }

  const token2 = stage2.token;
  const info2 = buildFrameInfo({
    sourceWidth: token.sourceWidth, sourceHeight: token.sourceHeight,
    contentWidth: token2.contentWidth, contentHeight: token2.contentHeight,
    cropOrigin: [crop[0], crop[1]], cropSize: [crop[2], crop[3]],
  });
  const meta2 = {
    width: token2.width, height: token2.height, token: token2,
    contentOffset: token2.contentOffset ?? [0, 0],
    contentWidth: token2.contentWidth, contentHeight: token2.contentHeight,
    convention: conv, stage: 2, crop, description,
  };

  let parsed2 = null;
  let point2 = null;
  let locate2Err = null;
  try {
    parsed2 = normalizeHookResult(await runLocate(stage2.png, meta2));
    if (parsed2) point2 = toSource(parsed2, conv, info2, meta2);
  } catch (e) {
    locate2Err = String(e?.message ?? e);
  }
  const valid2 = point2 && inBounds(point2, info2);

  const finalPoint = valid2 ? point2 : valid1 ? point1 : null;
  const stage = valid2 ? "cascade" : valid1 ? "direct" : "fallback";
  return makeResult(stage, finalPoint, {
    mark: parsed2?.mark ?? mark1,
    size: sourceSize,
    crop,
    candidate: detected,
    reason: valid2 ? "stage-2 crop point" : (locate2Err ? `stage-2 locate failed: ${locate2Err}` : "stage-2 did not improve"),
    code: valid2 ? "ok" : locate2Err ? "locate-failed" : valid1 ? "ok" : "no-point",
    retryable: !!locate2Err && !valid1,
  });
}
