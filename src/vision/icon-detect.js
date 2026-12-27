// Local MIT `icon_detect_v3` detector seam (SOTA §2.2.4). Default OFF: when disabled, weights
// are missing, or no injected runtime is present this returns `[]` in under a millisecond, never
// throws, and never spawns a process. Only MIT icon_detect_v3 weights are used; the AGPL YOLOv8
// `icon_detect` model is never referenced or loaded.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { platform } from "../platform/index.js";

function defaultModelPath() {
  return join(platform.stateDir(), "vision", "icon-detect-v3", "model.pt");
}

function isEnabled(opts) {
  return opts.enabled === true || process.env.CODESKYDIVE_ICON_DETECT === "1";
}

function parts(b) {
  if (Array.isArray(b?.bbox) && b.bbox.length === 4) return b.bbox.map(Number);
  return [Number(b?.x), Number(b?.y), Number(b?.width), Number(b?.height)];
}

// Intersection-over-union of two boxes `{x,y,width,height}`; 0 when either is malformed.
export function boxIoU(a, b) {
  const [ax, ay, aw, ah] = parts(a);
  const [bx, by, bw, bh] = parts(b);
  if (![ax, ay, aw, ah, bx, by, bw, bh].every(Number.isFinite) || aw <= 0 || ah <= 0 || bw <= 0 || bh <= 0) return 0;
  const x1 = Math.max(ax, bx); const y1 = Math.max(ay, by);
  const x2 = Math.min(ax + aw, bx + bw); const y2 = Math.min(ay + ah, by + bh);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const union = aw * ah + bw * bh - inter;
  return union > 0 ? inter / union : 0;
}

// Pure geometry merge: drop icon boxes overlapping an existing UIA/OCR mark at IoU >= threshold
// (UFO² overlap dedup); append the rest as new `source:"icon"` marks. Existing marks are cloned.
export function augmentMarks(existingMarks, iconBoxes, iouThreshold = 0.5) {
  const marks = (existingMarks ?? []).map((m) => ({ ...m }));
  let nextId = marks.reduce((n, m) => Math.max(n, Number(m.id) || 0), 0) + 1;
  for (const box of iconBoxes ?? []) {
    const [x, y, width, height] = parts(box);
    if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) continue;
    const overlap = marks.some((m) => boxIoU(m, box) >= iouThreshold);
    if (overlap) continue;
    marks.push({
      id: nextId++, label: box.label ?? "", source: "icon",
      x, y, width, height, bbox: [x, y, width, height], center: [Math.round(x + width / 2), Math.round(y + height / 2)],
      score: box.score ?? 1,
    });
  }
  return marks;
}

// detectIcons(pngBase64, opts) -> [{ x, y, width, height, score, source: "icon" }]
// opts.runtime: injected async infer fn `(pngB64, { modelPath }) => boxes[]` (tests / future bridge).
// opts.modelPath overrides the default weights location; opts.enabled forces the detector on.
// The persistent/short Python torch.jit bridge is owned by the integration harness; this module
// never spawns a child process itself.
export async function detectIcons(pngBase64, opts = {}) {
  try {
    if (!isEnabled(opts)) return [];
    const modelPath = opts.modelPath ?? defaultModelPath();
    if (!existsSync(modelPath)) return [];
    const runtime = opts.runtime;
    if (typeof runtime !== "function") return [];
    const boxes = await runtime(pngBase64, { modelPath });
    if (!Array.isArray(boxes)) return [];
    return boxes
      .map((b) => ({ x: Number(b.x), y: Number(b.y), width: Number(b.width), height: Number(b.height), score: Number(b.score) || 1, source: "icon" }))
      .filter((b) => [b.x, b.y, b.width, b.height].every(Number.isFinite) && b.width > 0 && b.height > 0);
  } catch {
    return []; // detector failure must never block the grounding pipeline
  }
}
