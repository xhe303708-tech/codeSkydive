// Shots contract for src/agent/shots.js (Lane 4, plan 6.3): per-convention click tool
// description, recursive nested-steps/point/object conversion, mark kept distinct from
// element, exact size + tokenId binding.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { tryImport, pick } from "./win-test-helpers.mjs";

let mod = null;
let Shots = null;
const PENDING = "pending module: src/agent/shots.js Lane 4 rewrite";

before(async () => {
  mod = await tryImport("../src/agent/shots.js", import.meta);
  if (mod) Shots = pick(mod, ["Shots"]);
});

const TOKEN = {
  id: "cap-1", sourceWidth: 1600, sourceHeight: 1000,
  contentWidth: 800, contentHeight: 500, cropOrigin: [0, 0],
};

function clickDescription(shots) {
  const decl = [{ function: { name: "click", description: "" } }];
  let out = shots.tools ? shots.tools(decl) : decl;
  const t = out?.[0]?.function?.description ?? out?.[0]?.description;
  return t || shots.clickDescription || shots.clickTool?.description || "";
}

// Tolerate both `toFrame(name, args, token)` and `toFrame(args, token)` shapes.
function toFrame(shots, args, token) {
  try {
    if (shots.toFrame.length >= 3) return shots.toFrame("click", args, token);
    if (shots.toFrame.length === 2) return shots.toFrame(args, token);
  } catch { /* fall through to the common shape */ }
  return shots.toFrame("click", args, token);
}

const DESCRIPTIONS = {
  norm1000: (d) => /0\s*[–-]\s*1000/.test(d) && /ruler/i.test(d),
  pixels: (d) => /pixel/i.test(d) && /content/i.test(d),
  norm1: (d) => /0\s*\.\.\s*1|fraction/i.test(d),
  norm1000yx: (d) => /\[y\s*,\s*x\]|\[y,x\]/.test(d) && /\{?\s*x\s*,?\s*y\s*\}?|semantic|x and y/i.test(d),
};

test("constructor accepts explicit convention and legacy norm boolean", (t) => {
  if (!mod || !Shots) return t.skip(PENDING);
  for (const convention of ["norm1000", "pixels", "norm1", "norm1000yx"]) {
    const shots = new Shots({ convention });
    assert.equal(shots.convention, convention, `convention stored for ${convention}`);
  }
  const legacy = new Shots({ norm: true });
  assert.equal(legacy.convention ?? (legacy.norm ? "norm1000yx" : "pixels"), "norm1000yx", "legacy norm:true maps 0-1000 named x/y (screen.test.js)");
});

test("click tool description matches the convention", (t) => {
  if (!mod || !Shots) return t.skip(PENDING);
  for (const [conv, check] of Object.entries(DESCRIPTIONS)) {
    const shots = new Shots({ convention: conv });
    const desc = clickDescription(shots);
    assert.ok(desc.length > 0, `${conv}: tool description exposed`);
    assert.ok(check(desc), `${conv}: description mismatch -> ${desc}`);
  }
});

test("toFrame converts nested steps, point/from/to arrays and {x,y}, keeps mark vs element", (t) => {
  if (!mod || !Shots) return t.skip(PENDING);
  const shots = new Shots({ convention: "pixels" });
  // Coordinate-driven action: object x/y, point/from/to arrays, nested steps all converted.
  const coords = {
    app: "Calculator",
    x: 400, y: 200,
    point: [400, 200],
    from: [0, 0], to: [100, 100],
    steps: [{ x: 400, y: 200 }, { point: [200, 100] }],
  };
  const out = toFrame(shots, coords, TOKEN);
  // Size and tokenId bind to this exact frame, never a mutable lastSize.
  assert.deepEqual(out.size, { width: TOKEN.sourceWidth, height: TOKEN.sourceHeight });
  assert.equal(out.tokenId, TOKEN.id);
  // Pixels convention: content 800x500 -> source 1600x1000, x=400 -> 800.
  assert.ok(Math.abs(out.x - 800) <= 1 && Math.abs(out.y - 400) <= 1, `object x/y mapped: ${JSON.stringify(out)}`);
  assert.ok(Array.isArray(out.point) && Math.abs(out.point[0] - 800) <= 1);
  assert.ok(Array.isArray(out.to) && Math.abs(out.to[0] - 200) <= 1);
  assert.ok(Array.isArray(out.steps) && out.steps.length === 2);
  assert.ok(Math.abs(out.steps[0].x - 800) <= 1);
  assert.ok(Math.abs(out.steps[1].point[0] - 400) <= 1);

  // Mark-driven action: mark passthrough stays distinct from the UIA element index.
  const marked = toFrame(shots, { app: "Calculator", mark: 7, element: 3, point: [400, 200] }, TOKEN);
  assert.equal(marked.mark, 7);
  assert.equal(marked.element, 3);
  assert.ok(Array.isArray(marked.point) && Math.abs(marked.point[0] - 800) <= 1);
});

test("norm1000yx object {x,y} keeps semantic x/y; array point stays [y,x] ordering", (t) => {
  if (!mod || !Shots) return t.skip(PENDING);
  const shots = new Shots({ convention: "norm1000yx" });
  const out = toFrame(shots, { app: "Calculator", x: 400, y: 200 }, TOKEN);
  // x=400 -> horizontal 0.4*1600=640; y=200 -> vertical 0.2*1000=200.
  assert.ok(Math.abs(out.x - 640) <= 1, `x semantic horizontal: ${JSON.stringify(out)}`);
  assert.ok(Math.abs(out.y - 200) <= 1, `y semantic vertical: ${JSON.stringify(out)}`);
});
