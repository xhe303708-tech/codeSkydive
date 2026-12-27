// Local perception with zero downloads and zero network (contract v2 section 6.1). UIA rectangles and
// OCR boxes are merged into one local target list; overlapping duplicates are merged by IoU > 0.6,
// keeping the UIA entry when both sources describe the same control.
//
// Inputs are injected: `uia` (accessible tree nodes) and `ocr` (recognized text boxes), `frame` the
// captured image dimensions, `scopeRect` the active window/screen crop. The function is pure given
// those inputs.

/** Intersection-over-Union of two `[x0,y0,x1,y1]` boxes; 0 when either is missing. */
export function iou(a, b) {
  if (!a || !b) return 0;
  const ax = Math.max(a[0], b[0]), ay = Math.max(a[1], b[1]);
  const bx = Math.min(a[2], b[2]), by = Math.min(a[3], b[3]);
  const iw = Math.max(0, bx - ax), ih = Math.max(0, by - ay);
  const inter = iw * ih;
  const areaA = Math.max(0, a[2] - a[0]) * Math.max(0, a[3] - a[1]);
  const areaB = Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
  const union = areaA + areaB - inter;
  return union > 0 ? inter / union : 0;
}

function centerOf(box) {
  if (!box) return null;
  return { x: Math.round((box[0] + box[2]) / 2), y: Math.round((box[1] + box[3]) / 2) };
}

/**
 * Merge UIA nodes and OCR boxes into a target list.
 * @param {object} o
 * @param {Array<{id?:string,text:string,role?:string,rect?:number[],box?:number[]}>} [o.uia]
 * @param {Array<{text:string,box:number[],confidence?:number}>} [o.ocr]
 * @param {{width?:number,height?:number}} [o.frame]
 * @param {number[]} [o.scopeRect]
 * @returns {{targets:Array, app:any, scopeRect:number[]|null, imageW:number, imageH:number, capturedAt:string}}
 */
export function perceiveLocally({ app = null, scopeRect = null, frame = null, uia = [], ocr = [] }) {
  const imageW = frame?.width ?? frame?.width ?? null;
  const imageH = frame?.height ?? frame?.height ?? null;
  const capturedAt = new Date().toISOString();
  const targets = [];

  const push = (entry) => {
    const box = entry.box;
    if (!box) return;
    const existing = targets.find((t) => iou(t.box, box) > 0.6);
    if (existing) {
      // Keep the UIA entry (it carries role and automation id); only replace an OCR-only duplicate.
      if (entry.source === "uia" && existing.source !== "uia") Object.assign(existing, entry);
      return;
    }
    targets.push({ ...entry, center: centerOf(box), scopeRect, imageW, imageH, capturedAt });
  };

  for (const node of uia) {
    push({
      id: node.id ?? `uia-${targets.length}`,
      text: node.text ?? "",
      role: node.role ?? null,
      box: node.rect ?? node.box,
      source: "uia",
    });
  }
  for (const o of ocr) {
    push({
      id: o.id ?? `ocr-${targets.length}`,
      text: o.text ?? "",
      role: "text",
      box: o.box,
      confidence: o.confidence,
      source: "ocr",
    });
  }

  return { targets, app, scopeRect, imageW, imageH, capturedAt };
}
