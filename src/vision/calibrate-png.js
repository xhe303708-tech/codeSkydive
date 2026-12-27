// Pure Node synthetic calibration PNGs: a self-contained 8-bit RGB PNG encoder (zlib deflate,
// CRC32, IHDR/IDAT/IEND) plus dark desktop-like frames with high-contrast targets at known
// exact centres. No external dependencies. Used by calibrate.js for offline convention
// disambiguation; real pixels here are exact source-content pixels (no ruler margin).

import { deflateSync } from "node:zlib";

export const CALIB_WIDTH = 1280;
export const CALIB_HEIGHT = 800;

// Targets spread across corners, edges, centre and a small icon. `point` is the exact centre
// in source content pixels. `size` is the marker diameter (the last one is a small icon).
const TARGETS = [
  { point: [120, 90], color: [220, 60, 60], label: "red target", size: 28 },
  { point: [1160, 90], color: [60, 200, 220], label: "cyan target", size: 28 },
  { point: [120, 710], color: [230, 200, 60], label: "yellow target", size: 28 },
  { point: [1160, 710], color: [70, 190, 90], label: "green target", size: 28 },
  { point: [640, 400], color: [235, 235, 235], label: "white target", size: 28 },
  { point: [640, 90], color: [240, 140, 50], label: "orange target", size: 28 },
  { point: [640, 710], color: [170, 100, 220], label: "purple target", size: 28 },
  { point: [120, 400], color: [230, 60, 160], label: "pink small icon", size: 16 },
];

const BG = [24, 25, 27];
const RING = [10, 10, 12];
const DISTRACTORS = [
  { x: 320, y: 200, w: 180, h: 56, color: [70, 72, 78] },
  { x: 800, y: 200, w: 180, h: 56, color: [88, 90, 96] },
  { x: 320, y: 500, w: 180, h: 56, color: [88, 90, 96] },
  { x: 800, y: 500, w: 180, h: 56, color: [70, 72, 78] },
  { x: 500, y: 330, w: 120, h: 36, color: [60, 62, 68] },
  { x: 660, y: 480, w: 120, h: 36, color: [60, 62, 68] },
];

// --- CRC32 -------------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const body = Buffer.concat([typeBuf, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// Encode an RGB pixel buffer (Uint8Array, length w*h*3, row-major) as an 8-bit RGB PNG.
export function encodePng(width, height, pixels) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: RGB
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const raw = Buffer.alloc(height * (1 + width * 3));
  const pix = Buffer.from(pixels.buffer, pixels.byteOffset, pixels.byteLength);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (1 + width * 3);
    raw[rowStart] = 0; // filter: none
    pix.copy(raw, rowStart + 1, y * width * 3, (y + 1) * width * 3);
  }
  return Buffer.concat([
    PNG_SIGNATURE,
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// --- Tiny drawing canvas ------------------------------------------------------------------

function makeCanvas(width, height) {
  const pixels = new Uint8Array(width * height * 3);
  const set = (x, y, color) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const i = (y * width + x) * 3;
    pixels[i] = color[0]; pixels[i + 1] = color[1]; pixels[i + 2] = color[2];
  };
  const rect = (x, y, w, h, color) => {
    for (let yy = y; yy < y + h; yy += 1) for (let xx = x; xx < x + w; xx += 1) set(xx, yy, color);
  };
  const circle = (cx, cy, radius, color) => {
    const r = Math.ceil(radius);
    for (let dy = -r; dy <= r; dy += 1) {
      const dx = Math.floor(Math.sqrt(radius * radius - dy * dy));
      for (let xx = cx - dx; xx <= cx + dx; xx += 1) set(xx, cy + dy, color);
    }
  };
  return { pixels, set, rect, circle };
}

function paintBackground(canvas) {
  canvas.rect(0, 0, CALIB_WIDTH, CALIB_HEIGHT, BG);
  for (const d of DISTRACTORS) canvas.rect(d.x, d.y, d.w, d.h, d.color);
}

function paintTarget(canvas, target) {
  const [cx, cy] = target.point;
  const r = target.size / 2;
  canvas.circle(cx, cy, r + 2, RING);
  canvas.circle(cx, cy, r, target.color);
}

// One multi-point sheet: every target on a single frame, with all their exact centres.
export function generateCalibrationShots() {
  const canvas = makeCanvas(CALIB_WIDTH, CALIB_HEIGHT);
  paintBackground(canvas);
  for (const t of TARGETS) paintTarget(canvas, t);
  return {
    png: encodePng(CALIB_WIDTH, CALIB_HEIGHT, canvas.pixels),
    points: TARGETS.map((t) => t.point),
    width: CALIB_WIDTH,
    height: CALIB_HEIGHT,
  };
}

// Single-target cases: one target per PNG so a returned coordinate can be compared against
// one unambiguous ground-truth point (corner vs centre separates norm1 vs norm1000 vs yx swap).
export function generateCalibrationCases() {
  return TARGETS.map((t) => {
    const canvas = makeCanvas(CALIB_WIDTH, CALIB_HEIGHT);
    paintBackground(canvas);
    paintTarget(canvas, t);
    return {
      png: encodePng(CALIB_WIDTH, CALIB_HEIGHT, canvas.pixels),
      targetPoint: t.point,
      label: t.label,
      width: CALIB_WIDTH,
      height: CALIB_HEIGHT,
    };
  });
}
