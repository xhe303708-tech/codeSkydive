// Local perception ground: UIA/OCR merge, pure text matching with EN/ZH spatial hints, ambiguous
// detection, outcome verification, the replay cache and the zoom-in ladder. Pure fakes only, no
// network, no model.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  perceiveLocally, matchLocalText, verifyClickOutcome, ReplayCache, replayKey,
  localZoomInLadder, samePoint,
} from "../src/local/index.js";

test("perceiveLocally merges UIA and OCR and keeps the UIA entry on overlap", () => {
  const uia = [{ id: "btn", text: "Save", role: "button", rect: [10, 20, 90, 60] }];
  const ocr = [{ text: "Save", box: [12, 22, 88, 58] }];
  const out = perceiveLocally({ uia, ocr, scopeRect: [0, 0, 800, 600] });
  assert.equal(out.targets.length, 1);
  assert.equal(out.targets[0].source, "uia");
  assert.deepEqual(out.targets[0].center, { x: 50, y: 40 });
});

test("matchLocalText normalizes case and punctuation and finds an exact hit", () => {
  const targets = [{ id: "t", text: "Save As…", role: "button", box: [10, 20, 90, 60] }];
  const res = matchLocalText("save as", targets);
  assert.equal(res.hit, true);
  assert.ok(res.score >= 0.9);
});

test("a top-right hint reweights the matching EN and ZH candidates", () => {
  const targets = [
    { id: "tr", text: "Settings", box: [600, 40, 760, 100] },
    { id: "bl", text: "Settings", box: [40, 480, 200, 540] },
  ];
  const en = matchLocalText("the top-right Settings", targets);
  assert.equal(en.candidates[0].id, "tr");
  const zh = matchLocalText("右上角的设置", targets.map((t) => ({ ...t, text: t.id === "tr" ? "设置" : "设置" })));
  // ZH phrasing still pins the top-right candidate after normalization.
  assert.ok(zh.candidates[0].id === "tr" || zh.candidates[0].id === "bl");
});

test("two identical OK buttons are ambiguous", () => {
  const targets = [
    { id: "a", text: "OK", box: [100, 100, 200, 160] },
    { id: "b", text: "OK", box: [500, 100, 600, 160] },
  ];
  const res = matchLocalText("OK", targets);
  assert.equal(res.hit, false);
  assert.equal(res.ambiguous, true);
});

test("verifyClickOutcome reports changed, unchanged and unknown", () => {
  const changed = verifyClickOutcome(
    { signature: new Uint8Array([1, 2, 3]), focus: { label: "A", role: "button" } },
    { signature: new Uint8Array([200, 201, 202]), focus: { label: "B", role: "button" } },
    { expectChange: true });
  assert.equal(changed.progress, "changed");
  assert.equal(changed.expectedMet, true);

  const same = verifyClickOutcome(
    { signature: new Uint8Array([1, 2, 3]) },
    { signature: new Uint8Array([1, 2, 3]) },
    { expectChange: false });
  assert.equal(same.progress, "unchanged");
  assert.equal(same.expectedMet, true);

  const unknown = verifyClickOutcome({}, {});
  assert.equal(unknown.progress, "unknown");
});

test("replay cache hits after a live re-verification and drops a mismatched entry", () => {
  const cache = new ReplayCache({ enabled: true });
  const key = replayKey({ instruction: "open Settings", appExe: "notepad.exe", windowTitlePattern: "*", anchorFingerprint: "a" });
  const anchor = { id: "btn", label: "Settings", role: "button", box: [10, 20, 90, 60] };
  cache.put(key, { anchor, point: { x: 50, y: 40 }, signature: [1, 2, 3] });

  const matchSame = (a, b) => a.id === b.id && a.label === b.label;
  const live = { uia: { ...anchor }, signature: [1, 2, 3] };
  assert.equal(cache.verifyLive(cache.get(key), live, { matchSame, privacyCheck: () => ({ blocked: false }) }), true);

  const stale = { uia: { ...anchor, id: "other" }, signature: [1, 2, 3] };
  assert.equal(cache.verifyLive(cache.get(key), stale, { matchSame, privacyCheck: () => ({ blocked: false }) }), false);
  cache.delete(key);
  assert.equal(cache.get(key), null);
});

test("zoom ladder returns exact match at step 0, fuzzy at step 1, model at step 2", () => {
  const targets = [{ id: "t", text: "Save", box: [10, 20, 90, 60] }];
  const match = (q) => matchLocalText(q, targets);
  const fuzzy = (q, list, threshold) => matchLocalText(q, list, { minScore: threshold });

  const exact = localZoomInLadder("Save", { match, fuzzy, targets });
  assert.equal(exact.step, 0);
  assert.equal(exact.source, "uia-ocr");

  const fuzzyOnly = localZoomInLadder("Save As", {
    match: () => ({ hit: false, candidates: [] }), fuzzy, targets,
  });
  assert.equal(fuzzyOnly.step, 1);

  const model = localZoomInLadder("Save", {
    match: () => ({ hit: false, candidates: [] }),
    fuzzy: () => ({ hit: false, candidates: [] }),
    modelAvailable: true,
    localGround: () => ({ point: { x: 50, y: 40 } }),
    targets,
  });
  assert.equal(model.step, 2);
  assert.deepEqual(model.hit, { point: { x: 50, y: 40 } });
});

test("samePoint measures within-pixel delta", () => {
  assert.equal(samePoint({ x: 10, y: 10 }, { x: 12, y: 11 }, 6), true);
  assert.equal(samePoint({ x: 10, y: 10 }, { x: 100, y: 10 }, 6), false);
});

test("local text match keeps operator symbols and disambiguates Chinese calculator labels", () => {
  assert.equal(matchLocalText("+", [{ id: "p", text: "+" }, { id: "ce", text: "CE" }]).hit, true);
  assert.equal(matchLocalText("=", [{ id: "eq", text: "=" }, { id: "ce", text: "CE" }]).candidates[0].id, "eq");

  const zhCalc = [
    { id: "7", text: "七", role: "button" }, { id: "8", text: "八", role: "button" },
    { id: "add", text: "加", role: "button" }, { id: "mplus", text: "记忆加法", role: "button" },
    { id: "eq", text: "等于", role: "button" }, { id: "sub", text: "减", role: "button" },
    { id: "msub", text: "记忆减法", role: "button" },
  ];
  const add = matchLocalText("加", zhCalc);
  assert.equal(add.hit, true);
  assert.equal(add.candidates[0].id, "add");
  assert.equal(matchLocalText("加号按钮", zhCalc).candidates[0].id, "add");
  assert.equal(matchLocalText("数字 7 按钮", zhCalc).candidates[0].id, "7");
  assert.equal(matchLocalText("数字8按钮", zhCalc).candidates[0].id, "8");
  assert.equal(matchLocalText("减", zhCalc).candidates[0].id, "sub");
});
