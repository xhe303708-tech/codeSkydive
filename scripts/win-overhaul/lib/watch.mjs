// Watch-phase helpers: capture spaced frames of the video region, compute local inter-frame luma
// motion scores, and assemble a 2x2 contact sheet into the evidence pack. Pure local, zero API.
import { decodePng, encodePng, tile2x2, lumaDiff } from "./png-tile.mjs";
import { sleep } from "./observe.mjs";

async function captureOne(client, ctx, rect) {
  const fr = await client.call("frame", { ...ctx, max_width: 0, ocr: false,
    annotate: { som: false, rulers: false } }, { timeoutMs: 8000 });
  if (!rect) {
    const pngBuf = Buffer.from(fr.png, "base64");
    return { pngBuf, img: decodePng(pngBuf), window: fr.window, cropped: false, ts: Date.now() };
  }
  // Crop locally from the clean full-window capture: keeps crop origin in window pixel space
  // and avoids stale cached per-crop session textures.
  const src = decodePng(Buffer.from(fr.png, "base64"));
  const x0 = Math.max(0, Math.min(src.width - 1, Math.round(rect[0])));
  const y0 = Math.max(0, Math.min(src.height - 1, Math.round(rect[1])));
  const w = Math.max(1, Math.min(src.width - x0, Math.round(rect[2])));
  const h = Math.max(1, Math.min(src.height - y0, Math.round(rect[3])));
  const out = Buffer.alloc(w * h * 4, 255);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const s = ((y0 + y) * src.width + (x0 + x)) * 4, d = (y * w + x) * 4;
    out[d] = src.data[s]; out[d + 1] = src.data[s + 1]; out[d + 2] = src.data[s + 2]; out[d + 3] = 255;
  }
  const img = { width: w, height: h, data: out };
  return { pngBuf: encodePng(img), img, window: fr.window, cropped: true, ts: Date.now() };
}

// Capture `n` frames spaced `gapMs` apart. `rect` optional [x,y,w,h] in source pixels.
export async function captureFrames(client, ctx, n = 4, gapMs = 1800, rect = null) {
  const frames = [];
  for (let i = 0; i < n; i++) {
    frames.push(await captureOne(client, ctx, rect));
    if (i < n - 1) await sleep(gapMs);
  }
  return frames;
}

// Mean absolute luma difference between consecutive frames in the shared video region.
// Frames captured with `crop` are already in cropped image space, so diff the whole image then.
export function motionScores(frames, rect = null) {
  const scores = [];
  const r = frames[0]?.cropped ? null : rect;
  for (let i = 1; i < frames.length; i++) {
    scores.push(Number(lumaDiff(frames[i - 1].img, frames[i].img, r).toFixed(3)));
  }
  return scores;
}

// Assemble the 2x2 contact sheet and save it into the evidence dir. Returns {path, labels}.
export function saveContactSheet(frames, evidence, labels) {
  const sheet = tile2x2(frames.map((f) => f.pngBuf));
  const path = evidence.savePng(sheet, "video-watch-contact-sheet.png");
  evidence.setContactSheet(path);
  return { path, labels: labels ?? frames.map((_, i) => `t=+${i * 2}s`) };
}
