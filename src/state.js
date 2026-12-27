// The AX state an act returns after its plan. The whole tree of a busy window (剪映: ~345 elements,
// about 1 s to read and 23 KB of text) costs the agent time to read and the service time to dump,
// so the agent may ask for none, or for only the lines it will check.
//   undefined | "full"  the tree, cut at MAX_CHARS
//   "none"              nothing (no tree is read)
//   "a|b|c"             the window line plus the tree lines containing any of the substrings
// compact (an explicit option): the returned tree with repeated same-shape rows collapsed.
import { compactState } from "./agent/compact-state.js";
export const MAX_CHARS = 12000;

// Transient UIA/helper faults worth one clean retry before surfacing the AX state as unavailable.
const TRANSIENT = /0x80004005|UIAutomation|UIA|timeout|timed out|connection closed|ECONNLOST|busy|retry/i;
const isElevated = (e) => e?.code === "ELEVATED_TARGET" || /permission:\s*elevated|ELEVATED_TARGET/i.test(String(e?.message ?? ""));

export function filterState(tree, pattern) {
  const wants = String(pattern).split("|").map((w) => w.trim().toLowerCase()).filter(Boolean);
  const lines = String(tree).split("\n");
  const hits = lines.slice(1).filter((l) => wants.some((w) => l.toLowerCase().includes(w))).map((l) => l.trim());
  return [lines[0], ...(hits.length ? hits : [`(no line contains ${wants.join(" or ")})`])].join("\n");
}

export async function stateFor(x, app, mode, fresh = null, compact = false) {
  if (mode === "none") return "";
  let tree = fresh;
  if (tree == null) {
    let lastErr = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try { tree = await x.ax(app); break; }
      catch (e) {
        lastErr = e;
        if (isElevated(e)) { e.code = "ELEVATED_TARGET"; e.elevated = true; throw e; }
        if (attempt === 0 && TRANSIENT.test(e?.message ?? "")) { await new Promise((ok) => setTimeout(ok, 120)); continue; }
        return `AX state unavailable: ${e.message}`;
      }
    }
    if (tree == null && lastErr) return `AX state unavailable: ${lastErr.message}`;
  }
  const text = !mode || mode === "full" ? tree : filterState(tree, mode);
  return (compact ? compactState(text) : text).slice(0, MAX_CHARS);
}
