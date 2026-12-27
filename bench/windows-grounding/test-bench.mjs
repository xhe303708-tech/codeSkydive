// Offline self-test for the Windows grounding bench. Runs entirely locally:
// no API calls, no live helper, no focus/click on user windows.
//
//   node bench/windows-grounding/test-bench.mjs
//
// Generates synthetic targets to a temp dir, checks the evaluator against an
// oracle predictor (100%) and a far-offset predictor (0%), exercises the SFT
// exporter in both formats/layouts, and runs the QLoRA script's `--dry-run`
// (skipped gracefully if Python is absent). Temp files are removed in `finally`.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { generateSyntheticDataset } from "./synthetic-targets.mjs";
import { readJsonl, evaluatePredictions, evaluateWithLocate } from "./eval-grounding.mjs";
import { convertToSft } from "./export-sft.mjs";
import { runMissesImportTest } from "./test-import-misses.mjs";
import { runSotaSftTest } from "./test-sota-sft.mjs";

const thisFile = fileURLToPath(import.meta.url);
const thisDir = path.dirname(thisFile);

function assert(cond, msg) { if (!cond) throw new Error(`assertion failed: ${msg}`); }

function oraclePredictions(annotations) {
  return annotations.map((a) => ({ id: a.id, point: a.point }));
}

function farOffsetPredictions(annotations) {
  return annotations.map((a) => {
    const [w, h] = a.screen_size;
    // Opposite corner, deliberately outside every target bbox.
    return { id: a.id, point: [w - a.point[0], h - a.point[1]] };
  });
}

function centerPredictions(annotations) {
  return annotations.map((a) => ({ id: a.id, point: [Math.round(a.screen_size[0] / 2), Math.round(a.screen_size[1] / 2)] }));
}

function checkSftRecords(records, format) {
  assert(records.length > 0, "no SFT records");
  for (const r of records) {
    assert(Array.isArray(r.messages) && r.messages.length === 3, "messages must be system/user/assistant");
    const assistant = r.messages[2].content;
    if (format === "norm1000") {
      const m = assistant.match(/<point>(\d+) (\d+)<\/point>/);
      assert(m, `norm1000 tag missing: ${assistant}`);
      const x = Number(m[1]), y = Number(m[2]);
      assert(x >= 0 && x <= 1000 && y >= 0 && y <= 1000, "norm1000 coords out of 0..1000");
    } else {
      const m = assistant.match(/<\|box_start\|>\((\d+),(\d+)\),\((\d+),(\d+)\)<\|box_end\|>/);
      assert(m, `qwen-vl tag missing: ${assistant}`);
    }
  }
}

function runPythonDryRun(sftPath) {
  const candidates = [process.env.PYTHON, "python", "py -3"].filter(Boolean);
  for (const cand of candidates) {
    const [cmd, ...args] = cand.split(" ");
    const res = spawnSync(cmd, [...args, path.join(thisDir, "train-qlora", "train_grounding_qlora.py"),
      "--dry-run", "--dataset", sftPath, "--output", path.join(os.tmpdir(), "osd-bench-qlora-out")], { encoding: "utf8" });
    if (res.error && res.error.code === "ENOENT") continue;
    return { exitCode: res.status, stdout: res.stdout, stderr: res.stderr };
  }
  return { exitCode: null, skipped: true };
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "osd-bench-"));
  const summary = { ok: false, samples: 0, oracleAccuracy: null, farAccuracy: null, centerAccuracy: null, sft: {}, misses: null, sota: null, pythonDryRun: "skipped" };
  try {
    // 1. Synthetic dataset.
    const { annotations } = generateSyntheticDataset({ count: 24, seed: 42, outDir: tmp });
    summary.samples = annotations.length;
    assert(annotations.length >= 20, "generated at least 20 samples");

    // 2. Evaluator: oracle vs far-offset vs center heuristic.
    const oracle = evaluatePredictions(oraclePredictions(annotations), annotations);
    const far = evaluatePredictions(farOffsetPredictions(annotations), annotations);
    const center = evaluatePredictions(centerPredictions(annotations), annotations);
    summary.oracleAccuracy = oracle.overall.accuracy;
    summary.farAccuracy = far.overall.accuracy;
    summary.centerAccuracy = center.overall.accuracy;
    assert(oracle.overall.accuracy === 1, `oracle must be 100%, got ${oracle.overall.accuracy}`);
    assert(far.overall.accuracy === 0, `far-offset must be 0%, got ${far.overall.accuracy}`);

    // 3. CLI eval path: write dummy predictions and run the CLI.
    const predPath = path.join(tmp, "pred.jsonl");
    fs.writeFileSync(predPath, oraclePredictions(annotations).map((p) => JSON.stringify(p)).join("\n") + "\n");
    const gtPath = path.join(tmp, "annotations.jsonl");
    const cli = spawnSync(process.execPath, [path.join(thisDir, "eval-grounding.mjs"),
      "--predictions", predPath, "--ground-truth", gtPath, "--out", path.join(tmp, "report")], { encoding: "utf8" });
    assert(cli.status === 0, `eval CLI failed: ${cli.stderr}`);
    const report = JSON.parse(fs.readFileSync(path.join(tmp, "report", "report.json"), "utf8"));
    assert(report.overall.accuracy === 1, "CLI report accuracy must be 1");

    // 4. SFT exporter: both formats and layouts.
    for (const format of ["norm1000", "qwen-vl"]) {
      for (const layout of ["swift", "llamafactory"]) {
        const records = convertToSft(annotations, { format, layout });
        checkSftRecords(records, format);
        if (layout === "swift") assert(records[0].images?.length === 1, "swift record lists images");
        summary.sft[`${format}/${layout}`] = records.length;
      }
    }
    // 4b. Misses corrective-sample import (offline unit check).
    summary.misses = runMissesImportTest();

    // 4c. SOTA §2.5 upgrades: balance, dense, clean canvas, reflective, discretizer, demo.
    summary.sota = runSotaSftTest();

    const sftRecords = convertToSft(annotations, { format: "norm1000", layout: "swift" });
    const sftPath = path.join(tmp, "sft.jsonl");
    fs.writeFileSync(sftPath, sftRecords.map((r) => JSON.stringify(r)).join("\n") + "\n");

    // 5. Live-adapter shape: locateFn receives the PNG buffer and sample.
    const located = await evaluateWithLocate({ samples: annotations, imageDir: tmp, locateFn: async (buf, sample) => {
      assert(Buffer.isBuffer(buf), "locateFn receives a PNG buffer");
      return sample.point;
    } });
    assert(located.overall.accuracy === 1, "locateFn adapter must score the oracle at 100%");

    // 6. QLoRA dry-run (pure stdlib path); skip if Python missing.
    const py = runPythonDryRun(sftPath);
    if (py.skipped) {
      summary.pythonDryRun = "skipped";
    } else {
      summary.pythonDryRun = { exitCode: py.exitCode, planLine: (py.stdout.match(/estimated_total_gb\s*:\s*.*/) || [])[0] ?? null };
      assert(py.exitCode === 0, `python dry-run exited ${py.exitCode}: ${py.stderr}`);
    }

    summary.ok = true;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log(JSON.stringify(summary, null, 2));
  if (!summary.ok) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
