import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  ACTION_SPEEDS, normalizeActionSpeed, actionSpeedProfile, glideMsForDistance, preGlideMsFor, readActionSpeed, clearActionSpeedCache,
} from "../src/action-speed.js";

test("action speed normalization accepts the three official levels and defaults to balanced", () => {
  assert.deepEqual(ACTION_SPEEDS, ["deliberate", "balanced", "fast"]);
  assert.equal(normalizeActionSpeed("deliberate"), "deliberate");
  assert.equal(normalizeActionSpeed(" Fast "), "fast");
  assert.equal(normalizeActionSpeed("Balanced"), "balanced");
  assert.equal(normalizeActionSpeed("turbo"), "balanced");
  assert.equal(normalizeActionSpeed(null), "balanced");
  assert.equal(normalizeActionSpeed(undefined), "balanced");
});

test("deliberate is slower than balanced, fast is quicker, and balanced preserves legacy typing defaults", () => {
  for (const d of [0, 100, 500, 1200]) {
    const slow = glideMsForDistance(d, "deliberate");
    const mid = glideMsForDistance(d, "balanced");
    const quick = glideMsForDistance(d, "fast");
    assert.ok(slow > mid && mid > quick, `glide ordering at ${d}px: ${slow} > ${mid} > ${quick}`);
    assert.ok(preGlideMsFor(d, "deliberate") > preGlideMsFor(d, "fast"));
  }
  // Balanced keeps legacy typing pacing untouched (null chunk override, zero pause).
  assert.equal(actionSpeedProfile("balanced").typeChunkChars, null);
  assert.equal(actionSpeedProfile("balanced").typePauseMs, 0);
  assert.ok(preGlideMsFor(0, "balanced") >= 170 && preGlideMsFor(0, "balanced") <= 210);
  assert.equal(glideMsForDistance(500, "balanced", 2), glideMsForDistance(250, "balanced", 1), "DPI scale normalizes distance");
});

test("readActionSpeed reads ActionSpeed from injected dir, caches by mtime and handles bad/missing files", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "osd-speed-test-"));
  try {
    clearActionSpeedCache();
    assert.equal(readActionSpeed({ stateDir: dir }), "balanced"); // missing file -> default
    const file = path.join(dir, "app-settings.json");
    fs.writeFileSync(file, JSON.stringify({ ActionSpeed: "deliberate" }));
    assert.equal(readActionSpeed({ stateDir: dir }), "deliberate");
    const st = fs.statSync(file);
    // Rewrite with same size keeping mtime -> cached value stays (proves cache works on mtime+size).
    fs.writeFileSync(file, JSON.stringify({ ActionSpeed: "deliberate" }));
    fs.utimesSync(file, st.atime, st.mtime);
    assert.equal(readActionSpeed({ stateDir: dir }), "deliberate");
    fs.writeFileSync(file, JSON.stringify({ ActionSpeed: "fast" }));
    fs.utimesSync(file, new Date(), new Date(Date.now() + 5000));
    assert.equal(readActionSpeed({ stateDir: dir }), "fast");
    fs.writeFileSync(file, "{broken json", { flag: "w" });
    fs.utimesSync(file, new Date(), new Date(Date.now() + 10000));
    assert.equal(readActionSpeed({ stateDir: dir }), "balanced");
  } finally {
    clearActionSpeedCache();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
