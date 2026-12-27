// Observation helpers for the board/watch benches: signature settle polling, luma-signature
// diff, and parsing the 2048 harness's visible `Board: [16 ints]` line. Pure local, zero API.

// Fraction of signature entries that differ (tolerance 1). Empty/missing -> 1 (assume changed).
export function sigDiff(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || a.length === 0) return 1;
  let diff = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) diff++;
  return diff / a.length;
}

// Poll a signature reader until the luma stops changing for `stableMs`, or `timeoutMs`.
// `readSig()` returns the current signature array. Returns settle latency in ms.
export async function settle({ readSig, pollMs = 50, stableMs = 120, timeoutMs = 600 }) {
  const t0 = performance.now();
  let prev = await readSig();
  let lastChange = t0;
  for (;;) {
    await new Promise((r) => setTimeout(r, pollMs));
    const now = performance.now();
    const cur = await readSig();
    if (sigDiff(prev, cur) > 0.001) lastChange = now;
    prev = cur;
    if (now - lastChange >= stableMs || now - t0 >= timeoutMs) break;
  }
  return Math.round(performance.now() - t0);
}

// Parse the harness board line: `Board: [0,2,0,...]` -> 16-length array of ints. Tolerates
// missing commas, OCR spaces between numbers, and bracket-less OCR output.
export function parseBoardText(text) {
  if (!text) return null;
  const s = String(text);
  const i = s.toLowerCase().indexOf("board");
  const seg = i >= 0 ? s.slice(i) : s;
  const bracketed = seg.match(/\[\s*(\d+(?:\s*,\s*\d+){0,15})\s*\]/);
  if (bracketed) {
    const arr = bracketed[1].split(/\s*,\s*/).map(Number);
    return arr.length === 16 ? arr : null;
  }
  const nums = seg.split(/\D+/).map((x) => x.trim()).filter(Boolean).map(Number)
    .filter((n) => Number.isFinite(n) && n >= 0);
  return nums.length >= 16 ? nums.slice(0, 16) : null;
}

// Build board array from a frame's OCR line list; sort lines by (y, x) before joining so OCR
// ordering does not depend on capture order.
export function boardFromFrame(fr) {
  if (!Array.isArray(fr?.text)) return null;
  const lines = fr.text.map((w) => ({ text: w.text ?? "", y: w.y ?? 0, x: w.x ?? 0 }))
    .sort((a, b) => a.y - b.y || a.x - b.x)
    .map((w) => w.text);
  return parseBoardText(lines.join(" "));
}

export function boardsMatch(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  return a.every((v, i) => v === b[i]);
}

export function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
