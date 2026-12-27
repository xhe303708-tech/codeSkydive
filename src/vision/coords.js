// Coordinate-convention conversion: model-space pairs <-> uncropped source-content pixels.
// Pure functions, no imports from src/agent. Contract: docs/windows-overhaul-plan.md 6.2.
//
// Conventions (what the model writes in its answer):
//   pixels      absolute pixels of the image sent (content area, ruler margin excluded)
//   norm1000    [x, y] on a 0–1000 grid relative to content (Qwen-VL family)
//   norm1000yx  [y, x] on a 0–1000 grid, axis-swapped array (Gemini family)
//   norm1       [x, y] as 0..1 fractions of content width / height
//
// An "info" object describes the frame the model saw: rendered content size, the crop
// rectangle it sits inside, and the uncropped source size. modelToFrame / frameToModel
// move between the model's convention and uncropped source content pixels.

export const CONVENTIONS = Object.freeze(["pixels", "norm1000", "norm1000yx", "norm1"]);

const DEFAULT_CONVENTION = "norm1000";

const finiteNum = (v, fallback) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

// Normalize a caller-supplied convention. Booleans and unknown strings fall back to the
// existing default (`norm1000`); callers that want pixels must pass the explicit string.
export function normalizeConvention(c) {
  if (c === true) return DEFAULT_CONVENTION;
  if (typeof c === "string" && CONVENTIONS.includes(c)) return c;
  return DEFAULT_CONVENTION;
}

// Build an info object from raw frame dimensions (used by cascade / grounding callers that
// hold source + content sizes directly, rather than a Lane 3 token).
export function buildFrameInfo({
  sourceWidth, sourceHeight, contentWidth, contentHeight,
  cropOrigin = [0, 0], cropSize,
} = {}) {
  return {
    contentWidth: contentWidth ?? sourceWidth,
    contentHeight: contentHeight ?? sourceHeight,
    sourceWidth: sourceWidth ?? contentWidth,
    sourceHeight: sourceHeight ?? contentHeight,
    cropOriginX: finiteNum(cropOrigin?.[0], 0),
    cropOriginY: finiteNum(cropOrigin?.[1], 0),
    cropWidth: cropSize?.[0] ?? sourceWidth ?? contentWidth,
    cropHeight: cropSize?.[1] ?? sourceHeight ?? contentHeight,
  };
}

// Convert a Lane 3 token (`observeFrame` reply) into the info object modelToFrame expects.
// Full-frame token: cropSourceWidth = sourceWidth, cropOrigin = [0,0].
// Cropped token: cropSourceWidth = crop[2], cropOrigin = [crop[0], crop[1]].
//
// `token.width`/`token.height` are the actual PNG dimensions after any Node-side maxWidth
// downscale; `contentWidth/Height` may keep the helper's pre-scale content size. Image-space
// (pixels) coordinates are read off the PNG actually sent, so width/height win when present.
export function tokenInfo(token = {}) {
  const imageWidth = token.width ?? token.contentWidth;
  const imageHeight = token.height ?? token.contentHeight;
  return {
    contentWidth: imageWidth,
    contentHeight: imageHeight,
    imageWidth,
    imageHeight,
    sourceWidth: token.sourceWidth,
    sourceHeight: token.sourceHeight,
    cropOriginX: finiteNum(token.cropOrigin?.[0], 0),
    cropOriginY: finiteNum(token.cropOrigin?.[1], 0),
    cropWidth: token.cropSourceWidth ?? token.sourceWidth ?? imageWidth,
    cropHeight: token.cropSourceHeight ?? token.sourceHeight ?? imageHeight,
  };
}

// Align a model input size to ViT-friendly multiples of 28 (Qwen2.5-VL patch 14 x merge 2)
// while preserving aspect ratio. Returns `{ width, height }` as positive multiples of 28.
export function smartResize28(width, height) {
  const wIn = Math.max(1, Math.round(Number(width)) || 1);
  const hIn = Math.max(1, Math.round(Number(height)) || 1);
  const aspect = wIn / hIn;
  const snap28 = (v) => Math.max(28, Math.round(v / 28) * 28);
  // Anchor on height then on width; keep whichever anchor stays closest to the input aspect.
  const hA = snap28(hIn);
  const wA = snap28(hA * aspect);
  const wB = snap28(wIn);
  const hB = snap28(wB / aspect);
  const errA = Math.abs(wA / hA - aspect);
  const errB = Math.abs(wB / hB - aspect);
  const pick = errA <= errB ? { width: wA, height: hA } : { width: wB, height: hB };
  return { width: Math.max(28, pick.width), height: Math.max(28, pick.height) };
}

// Fill in defaults and guard against divide-by-zero when an info field is missing.
// imageWidth/imageHeight are the actual sent-PNG pixel dims (what `pixels` coordinates read off);
// when absent they fall back to rendered content dims, then source dims.
function resolveInfo(info = {}) {
  const cw = info.contentWidth ?? info.sourceWidth ?? 1;
  const ch = info.contentHeight ?? info.sourceHeight ?? 1;
  const iw = info.imageWidth ?? cw;
  const ih = info.imageHeight ?? ch;
  return {
    contentWidth: cw || 1,
    contentHeight: ch || 1,
    imageWidth: iw || 1,
    imageHeight: ih || 1,
    sourceWidth: info.sourceWidth ?? cw,
    sourceHeight: info.sourceHeight ?? ch,
    cropOriginX: finiteNum(info.cropOriginX, 0),
    cropOriginY: finiteNum(info.cropOriginY, 0),
    cropWidth: info.cropWidth ?? info.sourceWidth ?? cw,
    cropHeight: info.cropHeight ?? info.sourceHeight ?? ch,
  };
}

// Frame pixels are rounded to whole pixels (legacy toPixels contract); model-space values stay
// raw in frameToModel so a round-trip loses < 0.5 px.
const roundPx = (v) => Math.round(v);

function clamp(v, lo, hi) {
  const top = Math.max(lo, hi);
  return Math.min(Math.max(v, lo), top);
}

// Raw model array pair [a, b] -> content fractions [fx, fy]. For norm1000yx the array is
// [y, x], so the two axes are swapped here; named x/y objects are handled in pointObjToFrame.
function fractions([a, b], conv, info) {
  const A = Number(a);
  const B = Number(b);
  if (conv === "pixels") return [A / info.imageWidth, B / info.imageHeight];
  if (conv === "norm1") return [A, B];
  if (conv === "norm1000yx") return [B / 1000, A / 1000];
  return [A / 1000, B / 1000]; // norm1000
}

// Model array pair [a, b] -> [ux, uy] in uncropped source content pixels.
export function modelToFrame(coords, conv, info) {
  const c = normalizeConvention(conv);
  const i = resolveInfo(info);
  const [fx, fy] = fractions(coords ?? [0, 0], c, i);
  const ux = clamp(roundPx(i.cropOriginX + fx * i.cropWidth), i.cropOriginX, i.cropOriginX + i.cropWidth - 0.5);
  const uy = clamp(roundPx(i.cropOriginY + fy * i.cropHeight), i.cropOriginY, i.cropOriginY + i.cropHeight - 0.5);
  return [ux, uy];
}

// Named {x, y} object -> [ux, uy]. Field names already say which axis is horizontal/vertical,
// so even for norm1000yx we never swap; only the scale convention differs.
export function pointObjToFrame({ x, y }, conv, info) {
  const c = normalizeConvention(conv);
  const i = resolveInfo(info);
  const X = Number(x);
  const Y = Number(y);
  let fx;
  let fy;
  if (c === "pixels") { fx = X / i.imageWidth; fy = Y / i.imageHeight; }
  else if (c === "norm1") { fx = X; fy = Y; }
  else { fx = X / 1000; fy = Y / 1000; } // norm1000 and norm1000yx
  const ux = clamp(roundPx(i.cropOriginX + fx * i.cropWidth), i.cropOriginX, i.cropOriginX + i.cropWidth - 0.5);
  const uy = clamp(roundPx(i.cropOriginY + fy * i.cropHeight), i.cropOriginY, i.cropOriginY + i.cropHeight - 0.5);
  return [ux, uy];
}

// Exact inverse of modelToFrame: uncropped source pixels -> model array pair [a, b].
// norm1000yx returns [yFrac*1000, xFrac*1000].
export function frameToModel([ux, uy], conv, info) {
  const c = normalizeConvention(conv);
  const i = resolveInfo(info);
  const fx = clamp((Number(ux) - i.cropOriginX) / i.cropWidth, 0, 1);
  const fy = clamp((Number(uy) - i.cropOriginY) / i.cropHeight, 0, 1);
  // Keep model-space values raw: rounding fractions here would amplify into source-pixel error.
  if (c === "pixels") return [fx * i.imageWidth, fy * i.imageHeight];
  if (c === "norm1") return [fx, fy];
  if (c === "norm1000yx") return [fy * 1000, fx * 1000];
  return [fx * 1000, fy * 1000];
}
