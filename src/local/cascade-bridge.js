// Adapts local UIA/OCR targets to the cascade's `localMatch` hook: turns the local target list
// into a single unambiguous, on-image point (contract v2 §6.2: score >= 0.9 and margin >= 0.15)
// so locateTarget resolves locally before any cloud grounding call.
import { matchLocalText } from "./text-match.js";

/**
 * @param {() => Promise<Array<{id?:string,text:string,role?:string,box:number[],center?:{x:number,y:number}}>> | Array} getTargets
 * @returns {(description: string, ctx?: object) => Promise<null | {point:[number,number], box:number[], source:string, score:number, target:object}>}
 */
export function makeLocalMatchHook(getTargets) {
  return async (description) => {
    let targets = [];
    try { targets = (await getTargets(description)) ?? []; } catch { return null; }
    if (!Array.isArray(targets) || !targets.length) return null;
    const ranked = matchLocalText(description, targets);
    if (!ranked.hit) return null;
    const top = ranked.candidates[0];
    const center = top.center ?? (top.box ? { x: Math.round((top.box[0] + top.box[2]) / 2), y: Math.round((top.box[1] + top.box[3]) / 2) } : null);
    if (!center) return null;
    return {
      point: [center.x, center.y], box: top.box ?? null, score: ranked.score,
      source: top.source === "uia" ? "local-uia" : "local-ocr", target: top,
    };
  };
}