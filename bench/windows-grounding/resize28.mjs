// Qwen2.5-VL / Fara image-size alignment helpers (local, dependency-free).
//
// Qwen2.5-VL uses ViT patch 14 + merge 2, so input width/height should be
// multiples of 28 to avoid fractional-patch blur. These helpers round a size
// up/nearest to a multiple of 28 and preserve aspect ratio under a pixel cap.
//
// A read-only dynamic import of `src/vision/coords.js` (`smartResize28`) is
// attempted first; if the service module is absent or shifted, the local
// fallback below keeps the bench self-contained.

const PATCH = 28;

export function roundTo28(n) {
  const v = Math.max(PATCH, Math.round(Number(n) / PATCH) * PATCH);
  return Math.round(v);
}

function localSmartResize28(width, height, maxPixels = 602112) {
  let w = roundTo28(width);
  let h = roundTo28(height);
  // Preserve aspect: if the capped box breaks ratio, scale the longer side down.
  if (w * h > maxPixels) {
    const scale = Math.sqrt(maxPixels / (w * h));
    w = roundTo28(w * scale);
    h = roundTo28(h * scale);
  }
  return { width: w, height: h, pixels: w * h };
}

let serviceResize = null;
async function loadServiceResize() {
  if (serviceResize !== null) return serviceResize;
  try {
    const mod = await import("../../../src/vision/coords.js");
    serviceResize = typeof mod.smartResize28 === "function" ? mod.smartResize28 : undefined;
  } catch {
    serviceResize = undefined;
  }
  return serviceResize;
}

// Sync local resize; kept for offline unit tests and non-importing contexts.
export function smartResize28(width, height, maxPixels) {
  return localSmartResize28(width, height, maxPixels);
}

// Async variant that prefers the service implementation when available.
export async function smartResize28Preferred(width, height, maxPixels) {
  const svc = await loadServiceResize();
  if (svc) return svc(width, height, maxPixels);
  return localSmartResize28(width, height, maxPixels);
}

// IoU between two [x1,y1,x2,y2] boxes (used by dense-sample non-overlap).
export function boxIoU(a, b) {
  const [ax1, ay1, ax2, ay2] = a;
  const [bx1, by1, bx2, by2] = b;
  const ix1 = Math.max(ax1, bx1);
  const iy1 = Math.max(ay1, by1);
  const ix2 = Math.min(ax2, bx2);
  const iy2 = Math.min(ay2, by2);
  if (ix2 <= ix1 || iy2 <= iy1) return 0;
  const inter = (ix2 - ix1) * (iy2 - iy1);
  const areaA = Math.max(0, ax2 - ax1) * Math.max(0, ay2 - ay1);
  const areaB = Math.max(0, bx2 - bx1) * Math.max(0, by2 - by1);
  const union = areaA + areaB - inter;
  return union > 0 ? inter / union : 0;
}
