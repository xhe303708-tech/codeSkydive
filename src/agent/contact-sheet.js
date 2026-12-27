// 2x2 contact-sheet tiling and local motion scoring for the `watch` observation profile
// (SOTA §2.3.1). Pure Node: decode/encode through the existing pure-JS PNG helper, no native
// helper, no external dependency.
import { decodePng, encodePng } from "../executor/native/png.js";

const TILE_GAP = 2;

// Box-average a decoded frame to an exact target width x height (RGBA preserved).
function fitExact(f, w, h) {
  if (f.width === w && f.height === h) return f;
  const out = Buffer.alloc(w * h * 4);
  const sx = f.width / w, sy = f.height / h;
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y * sy), y1 = Math.max(y0 + 1, Math.floor((y + 1) * sy));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(x * sx), x1 = Math.max(x0 + 1, Math.floor((x + 1) * sx));
      const sum = [0, 0, 0, 0];
      for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) {
        const s = (yy * f.width + xx) * 4;
        sum[0] += f.data[s]; sum[1] += f.data[s + 1]; sum[2] += f.data[s + 2]; sum[3] += f.data[s + 3];
      }
      const n = (y1 - y0) * (x1 - x0), d = (y * w + x) * 4;
      for (let k = 0; k < 4; k++) out[d + k] = Math.round(sum[k] / n);
    }
  }
  return { width: w, height: h, data: out };
}

// Decode and normalize every frame to one common tile size (the first frame's size; others are
// box-averaged to match exactly).
function normalizeFrames(pngBuffers) {
  const decoded = (pngBuffers || []).filter(Boolean).map((b) => {
    try { return decodePng(b); } catch { return null; }
  }).filter(Boolean);
  if (!decoded.length) throw new Error("contact-sheet: no valid PNG frames");
  const base = decoded[0];
  const frames = decoded.map((f) => fitExact(f, base.width, base.height));
  return { width: base.width, height: base.height, frames };
}

// Composite up to four frames into a 2x2 grid: TL, TR, BL, BR. Returns a PNG Buffer directly
// (labels are accepted for API compatibility but are not overlaid in this pure-JS path).
export async function tile2x2(pngBuffers, _labels = []) {
  const { width, height, frames } = normalizeFrames(pngBuffers);
  const W = width * 2 + TILE_GAP, H = height * 2 + TILE_GAP;
  const out = Buffer.alloc(W * H * 4);
  const slot = (i) => ({ x: i === 1 || i === 3 ? width + TILE_GAP : 0, y: i >= 2 ? height + TILE_GAP : 0 });
  for (let i = 0; i < Math.min(4, frames.length); i++) {
    const f = frames[i], o = slot(i);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const s = (y * width + x) * 4, d = ((o.y + y) * W + o.x + x) * 4;
        out[d] = f.data[s]; out[d + 1] = f.data[s + 1]; out[d + 2] = f.data[s + 2]; out[d + 3] = f.data[s + 3];
      }
    }
  }
  return encodePng({ width: W, height: H, data: out });
}

const lumaAt = (data, i) => 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];

// Per-frame mean luma and consecutive per-pixel mean absolute luma delta. Motion is the mean
// absolute per-pixel frame difference across the sequence (not a difference of average luma);
// near-zero motion over the window flags a paused/ended video.
export function motionScores(pngBuffers, epsilon = 1.0) {
  const frames = (pngBuffers || []).filter(Boolean).map((b) => {
    try { return decodePng(b); } catch { return null; }
  }).filter(Boolean);
  const lumas = frames.map((f) => {
    const out = new Float64Array(f.data.length / 4);
    for (let p = 0; p < out.length; p++) out[p] = lumaAt(f.data, p * 4);
    return out;
  });
  const means = lumas.map((l) => l.reduce((a, b) => a + b, 0) / Math.max(1, l.length));
  const deltas = [];
  for (let i = 1; i < lumas.length; i++) {
    const a = lumas[i - 1], b = lumas[i], n = Math.min(a.length, b.length);
    if (!n) continue;
    let sum = 0;
    for (let p = 0; p < n; p++) sum += Math.abs(a[p] - b[p]);
    deltas.push(sum / n);
  }
  const motion = deltas.length ? deltas.reduce((a, b) => a + b, 0) / deltas.length : 0;
  return { means, deltas, motion, static: motion < epsilon, frames: frames.length };
}

// Watch-profile hint when the video area has been static for the observation window.
export function watchPauseHint(score) {
  return score?.static && score.frames > 1
    ? "Video area pixels static for the window — likely paused or ended; click play if the user wants playback continued."
    : "";
}
