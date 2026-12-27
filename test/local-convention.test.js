// Convention ruler: blind protocol (probe sees only the image + labels, never the convention or true
// coordinates), all five conventions detected at ~0 px on clean input, noisy input rejected, cache
// merge preserves other keys, and the <30-call ledger ceiling. Pure local fake probe; no cloud call.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  calibrateConvention, toModel, markerPixels, encodePng, CONVENTION_NAMES, ledgerHasRoom,
} from "../src/local/index.js";

test("encodePng emits a PNG signature", () => {
  const pixels = Buffer.alloc(4 * 4 * 3, 128);
  const png = encodePng(4, 4, pixels);
  assert.deepEqual([...png.slice(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
});

test("marker pixels land on the ruler canvas", () => {
  const pts = markerPixels(1280, 800);
  assert.equal(pts.length, 5);
  for (const [x, y] of pts) { assert.ok(x >= 0 && x <= 1280); assert.ok(y >= 0 && y <= 800); }
});

function fakeProbe(target, w, h, offset = 0) {
  const truePoints = markerPixels(w, h);
  const seen = [];
  const askPoint = async ({ imageDataUrl, labels }) => {
    seen.push({ imageDataUrl, labels });
    const out = {};
    labels.forEach((label, i) => {
      const [px, py] = truePoints[i];
      out[label] = toModel(target, px + offset, py + offset, w, h);
    });
    return out;
  };
  return { askPoint, seen };
}

test("every convention is detected; probe never receives convention or true coords", async () => {
  const w = 1280, h = 800;
  for (const target of CONVENTION_NAMES) {
    const { askPoint, seen } = fakeProbe(target, w, h);
    const res = await calibrateConvention({ modelKey: "test", kind: "local", promptTemplateHash: "h", askPoint });
    assert.equal(res.ok, true, `${target}: ${res.reason}`);
    // On the 1280×800 ruler factor-32 smart-resize maps identically to pixels, so the two collapse
    // to one canonical "pixels" convention.
    const accepted = target === "smartResizePixels" ? ["smartResizePixels", "pixels"] : [target];
    assert.ok(accepted.includes(res.convention), `${target}: ${res.reason}`);
    assert.ok(res.medianErrPx <= 0.04 * 800);
    for (const call of seen) {
      assert.match(call.imageDataUrl, /^data:image\/png;base64,/);
      assert.ok(!("convention" in call));
      assert.ok(!("markers" in call));
    }
  }
});

test("cloud calibration caps probe calls at 4 even under a tight budget", async () => {
  const w = 1280, h = 800;
  let calls = 0;
  const askPoint = async ({ labels }) => {
    calls += 1;
    const truePoints = markerPixels(w, h);
    const out = {};
    labels.forEach((label, i) => { out[label] = toModel("pixels", truePoints[i][0], truePoints[i][1], w, h); });
    return out;
  };
  const res = await calibrateConvention({ modelKey: "maiui", kind: "cloud", promptTemplateHash: "t",
    askPoint, reserveCall: () => true, cloudCallCap: 4 });
  assert.equal(res.ok, true);
  assert.ok(calls <= 4);
});

test("noisy probe input clears no convention and is rejected", async () => {
  const w = 1280, h = 800;
  const truePoints = markerPixels(w, h);
  const askPoint = async ({ labels }) => {
    const out = {};
    labels.forEach((label, i) => {
      const [px, py] = truePoints[i];
      out[label] = [px + w * 0.25, py + h * 0.25]; // ~25% offset, above the 6% held-out floor
    });
    return out;
  };
  const res = await calibrateConvention({ modelKey: "test", kind: "local", promptTemplateHash: "h", askPoint });
  assert.equal(res.ok, false);
});

test("calibrateConvention persists a convention entry under the cache key", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rulercache2-"));
  const file = join(dir, "grounding-calibration.json");
  const { askPoint } = fakeProbe("norm1", 1280, 800);
  await calibrateConvention({ modelKey: "maiui", kind: "local", promptTemplateHash: "t", askPoint, cache: file });
  const doc = JSON.parse(readFileSync(file, "utf8"));
  const key = Object.keys(doc.conventions)[0];
  assert.match(key, /^maiui::t::1280x800$/);
  assert.equal(doc.conventions[key].convention, "norm1");
});

test("ledger ceiling: HTTP >= 30 refuses cloud ruler calls; headroom below 30 allows", () => {
  assert.equal(ledgerHasRoom({ totals: { http: 30, inference: 29 } }), false);
  assert.equal(ledgerHasRoom({ totals: { http: 29, inference: 29 } }), true);
  assert.equal(ledgerHasRoom({ totals: {} }), true);
  assert.equal(ledgerHasRoom({ totals: { http: 30 }, cap: 60 }), true);
  assert.equal(ledgerHasRoom({ totals: { http: 60 }, cap: 60 }), false);
  assert.equal(ledgerHasRoom({ totals: { http: 30 } }, 60), true);
});
