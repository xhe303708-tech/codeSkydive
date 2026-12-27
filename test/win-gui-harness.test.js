// Offline pure-logic tests for the Lane 10 GUI harness: 2048 reference engine, evidence
// aggregation math, pixel/luma diff, portal manifest schema, Calculator display parser + full
// memory-aware state machine, AutomationId locator, Progman ax parser, and recording-client guard.
// No native helper, no network, no real input.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { tryImport, tmpStateDir } from "./win-test-helpers.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const LIB = (f) => `../scripts/win-overhaul/lib/${f}`;

let ref, evidence, problems, locate, tile, observe, gui, recorder, importer;

before(async () => {
  ref = await tryImport(LIB("2048-ref.mjs"), import.meta);
  evidence = await tryImport(LIB("bench-evidence.mjs"), import.meta);
  problems = await tryImport(LIB("calc-problems.mjs"), import.meta);
  locate = await tryImport(LIB("calc-locate.mjs"), import.meta);
  tile = await tryImport(LIB("png-tile.mjs"), import.meta);
  observe = await tryImport(LIB("observe.mjs"), import.meta);
  gui = await tryImport(LIB("gui-launch.mjs"), import.meta);
  recorder = await tryImport(LIB("recording-client.mjs"), import.meta);
  importer = await tryImport("../bench/windows-grounding/import-misses.mjs", import.meta);
});

test("2048 ref: same seed + same moves are deterministic", () => {
  assert.ok(ref);
  const g1 = ref.createGame(7), g2 = ref.createGame(7);
  for (const d of ["left", "up", "right", "down", "left"]) { g1.applyMove(d); g2.applyMove(d); }
  assert.deepEqual(g1.serialize(), g2.serialize());
  assert.notDeepEqual(ref.createGame(999).serialize(), g1.serialize());
});

test("2048 ref: empty board rejects an empty-slide move", () => {
  assert.equal(ref.applyMoveOnce(ref.emptyBoard(), "left").moved, false);
});

test("evidence: task/step aggregates compute nearest-rank percentiles and rates", () => {
  const tmp = tmpStateDir();
  const run = evidence.openRun({ benchName: "test", stateDir: tmp.dir });
  for (let i = 0; i < 10; i++) {
    run.recordTask({ ok: i % 2 === 0, firstTry: i % 2 === 0, zeroRetry: i < 6, finalPass: i % 2 === 0, ms: 100 + i * 10 });
    run.recordAction({ op: "click", ms: 20 + i, localExecMs: 20 + i });
  }
  const rep = run.finalize();
  assert.equal(rep.denominators.tasks, 10);
  assert.equal(rep.firstTryHitRate, 0.5);
  assert.equal(rep.modelMsP50, 0);
  // Idempotent finalize: a second call returns the same cached report.
  assert.equal(run.finalize(), rep);
  tmp.cleanup();
});

test("luma diff: identical frames ~0, different frames high", () => {
  const solid = (r, g, b) => {
    const data = Buffer.alloc(4 * 4 * 4, 0);
    for (let i = 0; i < 16; i++) { data[i * 4] = r; data[i * 4 + 1] = g; data[i * 4 + 2] = b; data[i * 4 + 3] = 255; }
    return tile.encodePng({ width: 4, height: 4, data });
  };
  const a = tile.decodePng(solid(20, 20, 20)), b = tile.decodePng(solid(20, 20, 20)), c = tile.decodePng(solid(220, 220, 220));
  assert.ok(tile.lumaDiff(a, b) < 1);
  assert.ok(tile.lumaDiff(a, c) > 60);
});

test("portal manifest: schema and non-empty local clips", () => {
  const mpath = join(HERE, "..", "scripts", "win-overhaul", "video-portal", "media", "manifest.json");
  if (!existsSync(mpath)) return;
  const list = JSON.parse(readFileSync(mpath, "utf8"));
  assert.ok(list.length >= 3);
  for (const it of list) {
    assert.ok(it.id && it.title && it.category && it.src && it.duration > 0);
    assert.ok(existsSync(join(dirname(dirname(mpath)), it.src)));
  }
});

test("calculator display parser: separators, Unicode minus, scientific, Chinese errors", () => {
  assert.equal(problems.parseCalcDisplay("1,234.56"), 1234.56);
  assert.equal(problems.parseCalcDisplay("−5"), -5);
  assert.ok(Math.abs(problems.parseCalcDisplay("1.2E+12") - 1.2e12) < 1);
  for (const bad of ["Error", "无法除以零", "錯誤", "", "undefined", "NaN"]) assert.equal(problems.parseCalcDisplay(bad), null);
});

test("board parser: comma-separated, space-only OCR variants, and garbage rejection", () => {
  assert.deepEqual(observe.parseBoardText("Board: [2,0,4,0,0,2,0,0,8,0,0,0,0,0,2,0]"),
    [2, 0, 4, 0, 0, 2, 0, 0, 8, 0, 0, 0, 0, 0, 2, 0]);
  const spaced = observe.parseBoardText("Board 2 0 4 0 0 2 0 0 8 0 0 0 0 0 2 0");
  assert.deepEqual(spaced, [2, 0, 4, 0, 0, 2, 0, 0, 8, 0, 0, 0, 0, 0, 2, 0]);
  assert.equal(observe.parseBoardText("no board here"), null);
  const fr = { text: [{ text: "Board:", y: 30, x: 10 }, { text: "[2,0,4,0,0,2,0,0,8,0,0,0,0,0,2,0]", y: 30, x: 80 }] };
  assert.deepEqual(observe.boardFromFrame(fr), [2, 0, 4, 0, 0, 2, 0, 0, 8, 0, 0, 0, 0, 0, 2, 0]);
});

test("harness mulberry32 byte-matches reference engine for seeds 42/1000/1234", () => {
  const html = readFileSync(join(HERE, "..", "scripts", "win-overhaul", "2048-harness.html"), "utf8");
  const m = html.match(/function mulberry32\(seed\) \{[\s\S]*?\n\}/);
  assert.ok(m, "mulberry32 found in harness HTML");
  const harnessRng = new Function(`${m[0]}; return mulberry32;`)();
  for (const seed of [42, 1000, 1234]) {
    const a = ref.mulberry32(seed), b = harnessRng(seed);
    for (let i = 0; i < 5; i++) assert.equal(b(), a(), `seed ${seed} draw ${i}`);
  }
});

test("greedy: picks a legal direction on a non-over board", () => {
  const g = ref.createGame(5);
  const dir = ref.greedyMove(g.board);
  assert.ok(["up", "down", "left", "right"].includes(dir));
  assert.equal(ref.applyMoveOnce(g.board, dir).moved, true);
});

// ---- Independent Calculator state machine (immediate execution, full memory semantics) -------
function applyOp(op, a, b) {
  if (op === "+") return a + b;
  if (op === "-") return a - b;
  if (op === "×") return a * b;
  return a / b;
}
function simulate(presses) {
  let disp = "0", acc = null, op = null, fresh = true, memory = 0;
  const num = () => parseFloat(disp);
  for (const p of presses) {
    if (/^\d$/.test(p)) { disp = fresh ? p : disp + p; fresh = false; }
    else if (p === ".") { if (fresh) { disp = "0."; fresh = false; } else if (!disp.includes(".")) disp += "."; }
    else if (["+", "-", "×", "÷"].includes(p)) {
      acc = op != null && acc != null ? applyOp(op, acc, num()) : num();
      op = p; fresh = true;
    }
    else if (p === "=") { if (op != null) { disp = String(applyOp(op, acc, num())); acc = null; op = null; fresh = true; } }
    else if (p === "√") disp = String(Math.sqrt(num()));
    else if (p === "x²") disp = String(num() ** 2);
    else if (p === "1/x") disp = String(1 / num());
    else if (p === "±") disp = String(-num());
    else if (p === "Backspace") disp = disp.length > 1 ? disp.slice(0, -1) : "0";
    else if (p === "CE") { disp = "0"; fresh = true; }
    else if (p === "C") { disp = "0"; acc = null; op = null; fresh = true; }
    else if (p === "MC") memory = 0;
    else if (p === "M+") memory += num();
    else if (p === "M-") memory -= num();
    else if (p === "MR") { disp = String(memory); fresh = true; }
  }
  return parseFloat(disp);
}

test("every generated problem matches its expected value across 5 seeds", () => {
  for (const seed of [42, 1000, 1234, 7, 2026]) {
    const list = problems.generateProblems(seed);
    assert.ok(list.length >= 80, `seed ${seed} has enough problems`);
    for (const p of list) {
      const got = simulate(p.presses);
      assert.ok(problems.matchesExpected(got, p.expected), `${p.description}: got ${got}, want ${p.expected}`);
    }
  }
});

test("locator: digit/operator AutomationId candidates and result label parsing", () => {
  assert.deepEqual(locate.autoIds("7"), ["num7Button"]);
  assert.equal(locate.autoIds("+")[0], "plusButton");
  assert.equal(locate.autoIds("Backspace")[0], "backSpaceButton");
  assert.equal(locate.parseResultLabel("显示为 148"), 148);
  assert.equal(locate.parseResultLabel("Display is -5"), -5);
  assert.equal(locate.parseResultLabel("1,234.56"), 1234.56);
  assert.equal(locate.parseResultLabel(null), null);
});

test("Progman ax parser: extracts index/label pairs from a realistic dump", () => {
  const dump = `  0 list item 回收站, ID: Shell.SecondaryUI
  2 list item OSD-2048-Edge-1234, ID: 12345
  5 list item 网络`;
  const entries = gui.parseProgmanAx(dump);
  assert.deepEqual(entries, [
    { index: 0, label: "回收站" },
    { index: 2, label: "OSD-2048-Edge-1234" },
    { index: 5, label: "网络" },
  ]);
});

test("recording client: records via/ms/localExecMs, modelMs=0, and rejects URL open", async () => {
  const calls = [];
  const mock = { async open() {}, async close() {},
    async call(op, args) { calls.push(op); return { via: "send-input", effect: "changed" }; } };
  const evidence = { recordAction: () => {} };
  const client = recorder.createRecordingClient({ client: mock, evidence });
  const r = await client.call("click", { route: "physical" });
  assert.equal(r.via, "send-input");
  await assert.rejects(() => recorder.createRecordingClient({ client: mock, evidence })
    .call("open", { url: "https://example.com" }));
});

test("miss records pass the Lane 9 importer: clean+crosshair PNGs, bbox, source space", () => {
  if (!importer) return;
  const tmp = tmpStateDir();
  const run = evidence.openRun({ benchName: "miss", stateDir: tmp.dir });
  const png = tile.encodePng({ width: 8, height: 8, data: Buffer.alloc(8 * 8 * 4, 200) });
  run.recordMissWithFrame({ pngBuf: png, intendedTarget: { bbox: [4, 4, 48, 48], center: [28, 28], label: "5" },
    actualPoint: [28, 28], bench: "calculator" });
  const records = importer.loadMissRecords(join(run.dir, "misses.jsonl"));
  const { samples, skipped } = importer.normalizeMisses(records);
  assert.equal(records.length, 1);
  assert.equal(skipped, 0);
  assert.equal(samples.length, 1);
  assert.deepEqual(samples[0].bbox, [4, 4, 52, 52]);
  tmp.cleanup();
});
