// Read-only cascade/crop validation against an isolated helper on an isolated pipe.
// Requires an explicit --app or --hwnd; never picks a random foreground window. Verifies PNG
// dimensions, content offset/size, crop origin + source math, sig length, mark bboxes and the
// coords.js modelToFrame round-trip. Kills only the child it spawned.
import { setTimeout as sleep } from "node:timers/promises";
import { Buffer } from "node:buffer";
import { parseArgs, testPipe, defaultHelper, spawnHelper, connect, cleanup, repoRoot } from "./lib/smoke-client.mjs";
import { join } from "node:path";
import { importCoords } from "./lib/coords.mjs";

const args = parseArgs(process.argv.slice(2));
const helper = args.helper || defaultHelper();
const pipePath = args.pipe || testPipe();
const app = args.app || null;
const hwnd = args.hwnd ? Number(args.hwnd) : null;

if (!app && !hwnd) {
  console.error("refusing to run against an arbitrary window: pass --app <name> or --hwnd <id>");
  process.exit(2);
}
if (!helper) {
  console.error("no helper binary: pass --helper <path> or build the isolated release first");
  process.exit(2);
}

let child = null;
let client = null;
const failures = [];
const check = (cond, label) => { if (!cond) failures.push(label); };

function pngSize(png) {
  if (png.length < 24 || png.toString("ascii", 1, 4) !== "PNG") return null;
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

async function main() {
  child = spawnHelper(helper, pipePath);
  console.log(`smoke-cascade-crop: pid=${child.pid} pipe=${pipePath} app=${app ?? "hwnd:" + hwnd}`);

  let lastErr = null;
  for (let attempt = 0; attempt < 10; attempt++) {
    try { client = await connect(pipePath, () => {}); break; }
    catch (e) { lastErr = e; await sleep(500); }
  }
  if (!client) throw new Error(`helper did not open on ${pipePath}: ${lastErr?.message ?? lastErr}`);

  const base = app ? { app } : { hwnd };

  // Full annotated frame (rulers + SoM marks).
  const full = await client.call("frame", { ...base, annotate: true, want_sig: true }, { timeoutMs: 15000, launch: false });
  const fullPng = Buffer.from(full.png, "base64");
  const fullSize = pngSize(fullPng);
  check(fullSize && fullSize.width === full.width && fullSize.height === full.height, `full PNG dims ${JSON.stringify(fullSize)} vs ${full.width}x${full.height}`);
  check(Array.isArray(full.sig) && full.sig.length === 576, `sig length ${full.sig?.length}`);

  const sourceW = full.source_width ?? full.width;
  const sourceH = full.source_height ?? full.height;
  const cropW = Math.max(80, Math.round(sourceW * 0.4));
  const cropH = Math.max(80, Math.round(sourceH * 0.4));
  const cropX = Math.max(0, Math.round((sourceW - cropW) / 2));
  const cropY = Math.max(0, Math.round((sourceH - cropH) / 2));

  // Cropped frame: the crop rect must map into uncropped source coordinates.
  const crop = await client.call("frame", { ...base, crop: [cropX, cropY, cropW, cropH], annotate: true, want_sig: true }, { timeoutMs: 15000, launch: false });
  const cropPng = Buffer.from(crop.png, "base64");
  const cropSize = pngSize(cropPng);
  check(cropSize && cropSize.width === crop.width && cropSize.height === crop.height, `crop PNG dims ${JSON.stringify(cropSize)} vs ${crop.width}x${crop.height}`);
  const origin = crop.crop_origin ?? [0, 0];
  check(origin[0] === cropX && origin[1] === cropY, `crop origin ${JSON.stringify(origin)} vs [${cropX},${cropY}]`);
  check((crop.source_width ?? sourceW) >= cropX + cropW, "crop fits inside source width");
  check((crop.source_height ?? sourceH) >= cropY + cropH, "crop fits inside source height");

  const contentW = crop.content_width ?? crop.width;
  const contentH = crop.content_height ?? crop.height;
  for (const m of crop.marks ?? []) {
    const b = m.bbox ?? [];
    check(b[0] >= 0 && b[1] >= 0 && b[0] + (b[2] ?? 0) <= contentW && b[1] + (b[3] ?? 0) <= contentH, `mark bbox ${JSON.stringify(b)} inside ${contentW}x${contentH}`);
  }

  // coords.js round-trip: token -> model -> source -> model, under 0.5 source px.
  const coords = await importCoords();
  const token = {
    contentWidth: crop.content_width ?? crop.width, contentHeight: crop.content_height ?? crop.height,
    cropOrigin: origin, sourceWidth: crop.source_width ?? sourceW, sourceHeight: crop.source_height ?? sourceH,
    cropSourceWidth: cropW, cropSourceHeight: cropH,
  };
  const info = coords.tokenInfo(token);
  for (const fx of [0.1, 0.5, 0.9]) for (const fy of [0.1, 0.5, 0.9]) {
    // Exact inverse property on integer source pixels: source -> model -> integer source.
    const ux = Math.round(cropX + fx * (cropW - 1));
    const uy = Math.round(cropY + fy * (cropH - 1));
    const model = coords.frameToModel([ux, uy], "norm1000", info);
    const back = coords.modelToFrame(model, "norm1000", info);
    check(Math.abs(back[0] - ux) <= 0.5 && Math.abs(back[1] - uy) <= 0.5, `round-trip [${ux},${uy}] -> ${model} -> ${back}`);
  }

  const result = { frameOk: true, crop: [cropX, cropY, cropW, cropH], fullSize, cropSize, failures };
  console.log(JSON.stringify(result));
  if (failures.length) process.exitCode = 1;
}

main()
  .catch((e) => { console.error(`smoke-cascade-crop: ${e.message}`); process.exitCode = 1; })
  .finally(async () => { await cleanup({ child, client }); });
