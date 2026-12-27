// Self-owned pure-Node 2x2 contact-sheet tiler + local luma motion scoring. No external deps,
// no image npm package; reuses the read-only PNG decode/encode helpers from src/executor/native.
import { decodePng, encodePng } from "../../../src/executor/native/png.js";

// Tile four frame PNGs into a 2x2 contact sheet. All inputs are scaled to the first frame's
// size; background is black. Returns an encoded PNG Buffer.
export function tile2x2(pngBuffers) {
  if (!Array.isArray(pngBuffers) || pngBuffers.length !== 4) {
    throw new Error("tile2x2 needs exactly 4 PNG buffers");
  }
  const imgs = pngBuffers.map((b) => decodePng(b));
  const w = imgs[0].width, h = imgs[0].height;
  const W = w * 2, H = h * 2;
  const out = Buffer.alloc(W * H * 4, 0);
  const spots = [
    [0, 0], [w, 0], [0, h], [w, h],
  ];
  imgs.forEach((img, i) => {
    const [ox, oy] = spots[i];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const s = (y * img.width + x) * 4;
        const d = ((oy + y) * W + (ox + x)) * 4;
        out[d] = img.data[s]; out[d + 1] = img.data[s + 1];
        out[d + 2] = img.data[s + 2]; out[d + 3] = 255;
      }
    }
  });
  return encodePng({ width: W, height: H, data: out });
}

function luma(r, g, b) { return 0.2126 * r + 0.7152 * g + 0.0722 * b; }

// Mean absolute luma difference (0..255) between two decoded images over an optional rect
// [x, y, w, h] (image pixel space). Images must share dimensions; mismatched -> 1.0 sentinel.
export function lumaDiff(a, b, rect) {
  if (!a || !b || a.width !== b.width || a.height !== b.height) return 1;
  const rx = rect?.[0] ?? 0, ry = rect?.[1] ?? 0;
  const rw = rect?.[2] ?? a.width, rh = rect?.[3] ?? a.height;
  let sum = 0, n = 0;
  for (let y = ry; y < ry + rh && y < a.height; y++) {
    for (let x = rx; x < rx + rw && x < a.width; x++) {
      const s = (y * a.width + x) * 4;
      sum += Math.abs(luma(a.data[s], a.data[s + 1], a.data[s + 2]) -
        luma(b.data[s], b.data[s + 1], b.data[s + 2]));
      n++;
    }
  }
  return n ? sum / n : 1;
}

// Fraction of pixels whose luma differs by more than `threshold` (default 12/255).
export function changedFraction(a, b, rect, threshold = 12) {
  if (!a || !b || a.width !== b.width || a.height !== b.height) return 1;
  const rx = rect?.[0] ?? 0, ry = rect?.[1] ?? 0;
  const rw = rect?.[2] ?? a.width, rh = rect?.[3] ?? a.height;
  let changed = 0, n = 0;
  for (let y = ry; y < ry + rh && y < a.height; y++) {
    for (let x = rx; x < rx + rw && x < a.width; x++) {
      const s = (y * a.width + x) * 4;
      const la = luma(a.data[s], a.data[s + 1], a.data[s + 2]);
      const lb = luma(b.data[s], b.data[s + 1], b.data[s + 2]);
      if (Math.abs(la - lb) > threshold) changed++;
      n++;
    }
  }
  return n ? changed / n : 1;
}

export { decodePng, encodePng };
