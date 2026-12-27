// Local zoom-in ladder (contract v2 section 6.5). When a direct match misses, the ladder widens the
// search: exact UIA/OCR match, then a fuzzy match inside the active scope, then (only when the local
// model is installed and enabled) a cropped-region grounding call. The crop is never stretched; the
// crop offset and pixel scale map the model's point back to global coordinates.
//
// Every step is injected (`match`, `fuzzy`, `localGround`), so the ladder stays pure and testable.

/** Two points are within `delta` px of each other (futility signal for repeated tries). */
export function samePoint(a, b, delta = 6) {
  if (!a || !b) return false;
  return Math.hypot((a.x ?? a[0]) - (b.x ?? b[0]), (a.y ?? a[1]) - (b.y ?? b[1])) <= delta;
}

/** Map a point reported inside a cropped image back to global coordinates. */
export function mapCropPoint(point, cropOriginX, cropOriginY, scale = 1) {
  const px = point.x ?? point[0];
  const py = point.y ?? point[1];
  return {
    x: Math.round(cropOriginX + px / scale),
    y: Math.round(cropOriginY + py / scale),
  };
}

/**
 * Walk the matching ladder.
 * @param {string} target
 * @param {object} ctx
 * @param {Function} ctx.match      exact-match step: (target, targets) => {hit, candidates}
 * @param {Function} ctx.fuzzy      fuzzy step: (target, targets, threshold) => {hit, candidates}
 * @param {Function} [ctx.localGround]  crop-step: ({target, scopeRect, frame}) => point or null
 * @param {boolean} [ctx.modelAvailable]
 * @param {Array} [ctx.targets]
 * @param {number[]} [ctx.scopeRect]
 * @param {object} [ctx.frame]
 * @returns {{step:number, hit:any, source:"uia-ocr"|"fuzzy"|"local-model"|"none", candidates:Array}}
 */
export function localZoomInLadder(target, ctx) {
  const { match, fuzzy, localGround, modelAvailable = false, targets = [], scopeRect, frame } = ctx;

  const exact = match(target, targets);
  if (exact.hit) return { step: 0, hit: exact.candidates?.[0] ?? exact, source: "uia-ocr", candidates: exact.candidates ?? [] };

  const loose = fuzzy(target, targets, 0.78);
  if (loose.hit) return { step: 1, hit: loose.candidates?.[0] ?? loose, source: "fuzzy", candidates: loose.candidates ?? [] };

  if (modelAvailable && typeof localGround === "function") {
    const ground = localGround({ target, scopeRect, frame });
    if (ground) return { step: 2, hit: ground, source: "local-model", candidates: [ground] };
  }

  return { step: 3, hit: null, source: "none", candidates: [] };
}
