// Coordinate contract matrix for src/vision/coords.js (Lane 5, plan 6.2).
// Pure functions, zero agent imports: every convention x full / resized / cropped frame,
// round-trip error under 0.5 source px, no axis swap, edge clamping, tokenInfo mapping.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { tryImport, pick } from "./win-test-helpers.mjs";

let mod = null;
let coords = null;
const PENDING = "pending module: src/vision/coords.js (Lane 5)";

before(async () => {
  mod = await tryImport("../src/vision/coords.js", import.meta);
  if (!mod) return;
  coords = {
    normalizeConvention: pick(mod, ["normalizeConvention"]),
    modelToFrame: pick(mod, ["modelToFrame"]),
    pointObjToFrame: pick(mod, ["pointObjToFrame"]),
    frameToModel: pick(mod, ["frameToModel"]),
    tokenInfo: pick(mod, ["tokenInfo"]),
  };
});

// Info shapes per plan 6.2: { contentWidth, contentHeight, cropOriginX, cropOriginY, cropWidth, cropHeight }.
// Full frame: source == content, no crop.
const FULL = { contentWidth: 1600, contentHeight: 1000, cropOriginX: 0, cropOriginY: 0, cropWidth: 1600, cropHeight: 1000 };
// Resized: 1600x1000 source downscaled to 800x500 content.
const RESIZED = { contentWidth: 800, contentHeight: 500, cropOriginX: 0, cropOriginY: 0, cropWidth: 1600, cropHeight: 1000 };
// Offset crop: source 1600x1000, crop [137,91] size 400x300, rendered 800x600 content.
const CROPPED = { contentWidth: 800, contentHeight: 600, cropOriginX: 137, cropOriginY: 91, cropWidth: 400, cropHeight: 300 };

const CONVS = ["pixels", "norm1000", "norm1000yx", "norm1"];
const GRID = [0.1, 0.3, 0.5, 0.7, 0.9];

function modelPoint(conv, fx, fy) {
  if (conv === "pixels") return [fx * 800, fy * 500];
  if (conv === "norm1") return [fx, fy];
  if (conv === "norm1000") return [fx * 1000, fy * 1000];
  return [fy * 1000, fx * 1000]; // norm1000yx: array [y, x]
}

test("CONVENTIONS lists all four known spaces", (t) => {
  if (!mod) return t.skip(PENDING);
  assert.deepEqual([...mod.CONVENTIONS].sort(), ["norm1", "norm1000", "norm1000yx", "pixels"].sort());
});

test("normalizeConvention maps legacy booleans and unknowns to the locked defaults", (t) => {
  if (!mod) return t.skip(PENDING);
  assert.equal(coords.normalizeConvention(true), "norm1000");
  assert.equal(coords.normalizeConvention(undefined), "norm1000");
  assert.equal(coords.normalizeConvention("bogus"), "norm1000");
  for (const c of ["pixels", "norm1", "norm1000", "norm1000yx"]) assert.equal(coords.normalizeConvention(c), c);
});

test("round-trip model -> source -> model stays within 0.5 source px for every matrix cell", (t) => {
  if (!mod) return t.skip(PENDING);
  for (const info of [FULL, RESIZED, CROPPED]) {
    for (const conv of CONVS) {
      for (const fx of GRID) for (const fy of GRID) {
        const p = modelPoint(conv, fx, fy);
        const f = coords.modelToFrame(p, conv, info);
        assert.ok(Array.isArray(f) && f.length === 2, "modelToFrame returns [x, y]");
        const b = coords.frameToModel(f, conv, info);
        // Residual in source pixels: model-space delta scaled to source extent.
        const sx = Math.abs(b[0] - p[0]) * (conv === "pixels" ? info.cropWidth / info.contentWidth : info.cropWidth / 1000);
        const sy = Math.abs(b[1] - p[1]) * (conv === "pixels" ? info.cropHeight / info.contentHeight : info.cropHeight / 1000);
        assert.ok(sx < 0.5 && sy < 0.5, `${conv} info=${JSON.stringify(info)} p=${p} f=${f} back=${b} residual=(${sx},${sy})`);
      }
    }
  }
});

test("source pixel coordinates land inside the crop bounds (offset crop)", (t) => {
  if (!mod) return t.skip(PENDING);
  for (const conv of CONVS) {
    const f = coords.modelToFrame(modelPoint(conv, 0, 0), conv, CROPPED);
    assert.ok(f[0] >= CROPPED.cropOriginX - 1 && f[1] >= CROPPED.cropOriginY - 1);
    const g = coords.modelToFrame(modelPoint(conv, 1, 1), conv, CROPPED);
    assert.ok(g[0] <= CROPPED.cropOriginX + CROPPED.cropWidth + 1 && g[1] <= CROPPED.cropOriginY + CROPPED.cropHeight + 1);
    const edge = coords.modelToFrame([1200, -50], conv, CROPPED);
    assert.ok(edge[0] >= CROPPED.cropOriginX && edge[0] <= CROPPED.cropOriginX + CROPPED.cropWidth);
    assert.ok(edge[1] >= CROPPED.cropOriginY && edge[1] <= CROPPED.cropOriginY + CROPPED.cropHeight);
  }
});

test("norm1000yx swaps the array order; named {x,y} object fields never swap axes", (t) => {
  if (!mod) return t.skip(PENDING);
  const info = FULL;
  // Array [y, x] = [200, 400]: y=0.2, x=0.4.
  const arr = coords.modelToFrame([200, 400], "norm1000yx", info);
  assert.ok(Math.abs(arr[0] - 0.4 * info.cropWidth) < 1);
  assert.ok(Math.abs(arr[1] - 0.2 * info.cropHeight) < 1);
  // Object {x, y}: x stays horizontal, y vertical — same source point as above.
  const obj = coords.pointObjToFrame({ x: 400, y: 200 }, "norm1000yx", info);
  assert.ok(Math.abs(obj[0] - arr[0]) < 1);
  assert.ok(Math.abs(obj[1] - arr[1]) < 1);
  // Plain norm1000 array [x, y] = [400, 200] maps x=0.4, y=0.2.
  const plain = coords.modelToFrame([400, 200], "norm1000", info);
  assert.ok(Math.abs(plain[0] - 0.4 * info.cropWidth) < 1);
  assert.ok(Math.abs(plain[1] - 0.2 * info.cropHeight) < 1);
  // frameToModel for yx returns [y, x].
  const back = coords.frameToModel(arr, "norm1000yx", info);
  assert.ok(Math.abs(back[0] - 200) < 1);
  assert.ok(Math.abs(back[1] - 400) < 1);
});

test("pixel convention maps content pixels straight through to source pixels", (t) => {
  if (!mod) return t.skip(PENDING);
  const f = coords.modelToFrame([200, 100], "pixels", RESIZED);
  assert.ok(Math.abs(f[0] - 400) < 1); // 200/800 * 1600
  assert.ok(Math.abs(f[1] - 200) < 1); // 100/500 * 1000
  const o = coords.pointObjToFrame({ x: 200, y: 100 }, "pixels", RESIZED);
  assert.deepEqual(f, o);
});

test("tokenInfo: full-frame token keeps source extent; cropped token maps into the crop rect", (t) => {
  if (!mod || !coords.tokenInfo) return t.skip(PENDING);
  const fullToken = {
    contentWidth: 1600, contentHeight: 1000, cropOrigin: [0, 0],
    sourceWidth: 1600, sourceHeight: 1000,
  };
  const fi = coords.tokenInfo(fullToken);
  assert.equal(fi.cropOriginX, 0);
  assert.equal(fi.cropOriginY, 0);
  assert.equal(fi.cropWidth, 1600);
  assert.equal(fi.cropHeight, 1000);

  const cropToken = {
    contentWidth: 800, contentHeight: 600, cropOrigin: [137, 91],
    sourceWidth: 1600, sourceHeight: 1000, cropSourceWidth: 400, cropSourceHeight: 300,
  };
  const ci = coords.tokenInfo(cropToken);
  assert.equal(ci.cropOriginX, 137);
  assert.equal(ci.cropOriginY, 91);
  assert.equal(ci.cropWidth, 400);
  assert.equal(ci.cropHeight, 300);
  const corner = coords.modelToFrame([1000, 1000], "norm1000", ci);
  assert.ok(Math.abs(corner[0] - (137 + 400)) < 1);
  assert.ok(Math.abs(corner[1] - (91 + 300)) < 1);
});
