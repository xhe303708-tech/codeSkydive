// Screenshot-grounded Standard Calculator button geometry. Pure image-pixel grid calibrated on
// Windows 11 Calculator Standard 322x534 layout; button existence/labels verified from each SoM
// frame's UIA marks (labels only — never UIA element coords, never Invoke). `max_width` scaling
// maps cleanly since centers/boxes scale linearly with frame width/height.
import { SOM_ALIASES } from "./calc-locate.mjs";

const BASE_W = 322, BASE_H = 534;

// [col 0..3, row 0..5] in the main 4x6 keypad grid (row 0 is % CE C Backspace).
const MAIN_CELLS = {
  "%": [0, 0], "CE": [1, 0], "C": [2, 0], "Backspace": [3, 0],
  "1/x": [0, 1], "x²": [1, 1], "√": [2, 1], "÷": [3, 1],
  "7": [0, 2], "8": [1, 2], "9": [2, 2], "×": [3, 2],
  "4": [0, 3], "5": [1, 3], "6": [2, 3], "-": [3, 3],
  "1": [0, 4], "2": [1, 4], "3": [2, 4], "+": [3, 4],
  "±": [0, 5], "0": [1, 5], ".": [2, 5], "=": [3, 5],
};
const MEM_CELLS = { MC: 30, MR: 82, "M+": 134, "M-": 186 };

export function hasButtonLabel(marks, press) {
  const aliases = (SOM_ALIASES[press] ?? [String(press).toLowerCase()]).map((s) => s.toLowerCase());
  return (marks ?? []).some((m) => aliases.includes(String(m.label ?? m.name ?? "").trim().toLowerCase()));
}

// Returns image-pixel {center:[cx,cy], bbox:[x,y,w,h]} in the supplied frame's pixel space.
export function buttonBoxInImage(fr, press) {
  const sx = fr.width / BASE_W, sy = fr.height / BASE_H;
  if (MEM_CELLS[press] !== undefined) {
    const cx = MEM_CELLS[press] * sx, cy = 195.5 * sy;
    const w = 46 * sx, h = 28 * sy;
    return { center: [cx, cy], bbox: [cx - w / 2, cy - h / 2, w, h] };
  }
  const cell = MAIN_CELLS[press];
  if (!cell) return null;
  const [c, r] = cell;
  const cx = (43 + c * 79) * sx, cy = (238.5 + r * 53) * sy;
  const w = 76 * sx, h = 50 * sy;
  return { center: [cx, cy], bbox: [cx - w / 2, cy - h / 2, w, h] };
}

// Map image-space bbox to screen rectangle using frame.window DWM rect (1:1 scale factor included).
export function imageBoxToScreen(fr, bbox) {
  const kx = fr.window.width / Math.max(1, fr.width);
  const ky = fr.window.height / Math.max(1, fr.height);
  return [fr.window.x + bbox[0] * kx, fr.window.y + bbox[1] * ky, bbox[2] * kx, bbox[3] * ky];
}

export function pointInRect(pt, rect, pad = 2) {
  return Array.isArray(pt) && pt[0] >= rect[0] - pad && pt[0] <= rect[0] + rect[2] + pad
    && pt[1] >= rect[1] - pad && pt[1] <= rect[1] + rect[3] + pad;
}

// Draw red crosshair markers (image coords) on a clean PNG RGBA buffer (evidence only).
export function drawCrosshairs(imageData, points) {
  const { width: w, height: h, data } = imageData;
  for (const [px, py] of points) {
    const cx = Math.round(px), cy = Math.round(py);
    for (let d = -9; d <= 9; d++) {
      for (const [x, y] of [[cx + d, cy], [cx, cy + d]]) {
        if (x < 0 || y < 0 || x >= w || y >= h) continue;
        const i = (y * w + x) * 4;
        data[i] = 230; data[i + 1] = 30; data[i + 2] = 30; data[i + 3] = 255;
      }
    }
  }
  return imageData;
}
