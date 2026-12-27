#!/usr/bin/env node
// Offline QA performance smoke. No live apps, no network, no API calls.
// 1) Runs a safe subset of the repository's offline perf/QA tests, one file per process, and
//    reports pass/fail counts and wall time (catches slow or hanging files in that subset).
// 2) Measures pure in-process hot paths: planBatches, RunLog fan-out, streamed tool-call
//    accumulation, rewrite/join helpers and glide arithmetic.
// Usage: node scripts/qa-perf-smoke.mjs [--json] [--reps 3]
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { planBatches } from "../src/agent/pacing.js";
import { RunLog } from "../src/agent/run-log.js";
import { ToolCallAccumulator } from "../src/agent/chat-stream.js";
import { glideMsForDistance } from "../src/action-speed.js";
import { acceptRewrite, joinTakes } from "../src/agent/intent.js";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const argv = process.argv.slice(2);
const json = argv.includes("--json");
const reps = Math.max(1, Number(argv[argv.indexOf("--reps") + 1]) || 3);
const TEST_TIMEOUT_MS = 120_000;
const FIXED = [
  "test/perf-pipeline.test.js",
  "test/p0-speed-pipeline.test.js",
  "test/action-speed.test.js",
  "test/input-guard.test.js",
  "test/canvas-click.test.js",
];
const qaTests = readdirSync(join(root, "test")).filter((f) => /^qa-perf-.*\.test\.js$/.test(f)).sort().map((f) => `test/${f}`);
const files = [...FIXED, ...qaTests].filter((f) => existsSync(join(root, f)));

function runTestFile(file) {
  const started = performance.now();
  const r = spawnSync(process.execPath, ["--test", "--test-reporter=spec", file], {
    cwd: root, encoding: "utf8", timeout: TEST_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024,
  });
  const wallMs = Math.round(performance.now() - started);
  const out = `${r.stdout ?? ""}\n${r.stderr ?? ""}`;
  const num = (name) => { const m = new RegExp(`^\\s*ℹ ${name} (\\d+)`, "m").exec(out); return m ? Number(m[1]) : null; };
  const duration = /^\s*ℹ duration_ms ([\d.]+)/m.exec(out);
  const failedLines = out.split(/\r?\n/).filter((l) => /^\s*✖ /.test(l)).map((l) => l.trim().slice(0, 120));
  return {
    file, exit: r.status, timedOut: r.error?.code === "ETIMEDOUT", signal: r.signal ?? null,
    wallMs, tests: num("tests"), pass: num("pass"), fail: num("fail"), skipped: num("skipped"),
    reporterMs: duration ? Number(duration[1]) : null, failed: failedLines.slice(0, 4),
  };
}

const tests = files.map(runTestFile);

function bench(fn, iterations) {
  let best = Infinity, checksum = 0;
  for (let r = 0; r < reps; r++) {
    const t0 = performance.now();
    checksum = fn(iterations);
    const ms = performance.now() - t0;
    if (ms < best) best = ms;
  }
  return { iterations, bestMs: +best.toFixed(2), perSec: Math.round(iterations / (best / 1000)), checksum };
}

function mixedSteps(n) {
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    if (i % 17 === 0) out[i] = { open_app: "Notepad" };
    else if (i % 13 === 0) out[i] = { key: "Enter" };
    else if (i % 11 === 0) out[i] = { click: [i, 1] };
    else if (i % 7 === 0) out[i] = { type: "hello" };
    else out[i] = { click: i + 1 };
  }
  return out;
}

const micro = [];
{
  const steps = mixedSteps(30_000);
  const r = bench(() => {
    const groups = planBatches(steps);
    let n = 0;
    for (const g of groups) n += g.length;
    return n;
  }, 30_000);
  if (r.checksum !== steps.length) throw new Error(`planBatches lost steps: ${r.checksum} != ${steps.length}`);
  micro.push({ name: "planBatches (mixed steps)", ...r, note: "steps partitioned" });
}
{
  const log = new RunLog({ keep: 2000 });
  let seen = 0;
  for (let i = 0; i < 8; i++) log.subscribe(() => { seen++; });
  const r = bench((n) => {
    for (let i = 0; i < n; i++) log.publish({ type: "text", run_id: "r1", delta: "x" });
    return log.seq + (log.events.length << 20);
  }, 50_000);
  if (log.seq !== 50_000 * reps || seen !== 400_000 * reps) throw new Error(`RunLog fan-out mismatch seq=${log.seq} seen=${seen}`);
  micro.push({ name: "RunLog.publish (8 subscribers, keep=2000)", ...r, note: `${log.events.length} kept, seq ${log.seq}` });
}
{
  const args = '{"app":"calc","x":1,"description":"' + "a".repeat(20_000) + '"}';
  const r = bench(() => {
    let emitted = 0;
    const acc = new ToolCallAccumulator(() => { emitted++; });
    acc.add({ index: 0, id: "c1", function: { name: "click", arguments: args.slice(0, 12) } });
    for (let i = 12; i < args.length; i++) acc.add({ index: 0, function: { arguments: args[i] } });
    acc.finish();
    return emitted + acc.calls[0].function.arguments.length;
  }, 20_000);
  if (r.checksum !== 1 + args.length) throw new Error("ToolCallAccumulator did not reconstruct the fragment stream");
  micro.push({ name: "ToolCallAccumulator.add (20k fragments)", ...r, note: "fragmented argument stream" });
}
{
  const r = bench((n) => {
    let ok = 0;
    for (let i = 0; i < n; i++) {
      if (acceptRewrite("打开浏览器", "打开 浏览器") === "打开 浏览器") ok++;
      if (joinTakes("打开浏览器", "搜索海绵宝宝") === "打开浏览器，搜索海绵宝宝") ok++;
    }
    return ok;
  }, 50_000);
  if (r.checksum !== 100_000) throw new Error("rewrite/join helper mismatch");
  micro.push({ name: "acceptRewrite + joinTakes", ...r, note: "two calls per iteration" });
}
{
  const r = bench((n) => {
    let s = 0;
    for (let i = 0; i < n; i++) s += glideMsForDistance(i % 3000, ["deliberate", "balanced", "fast"][i % 3]);
    return s;
  }, 100_000);
  micro.push({ name: "glideMsForDistance", ...r, note: "pure arithmetic" });
}

const totalTests = tests.reduce((s, t) => s + (t.tests ?? 0), 0);
const totalPass = tests.reduce((s, t) => s + (t.pass ?? 0), 0);
const totalFail = tests.reduce((s, t) => s + (t.fail ?? 0), 0);
const failedFiles = tests.filter((t) => t.exit !== 0 || t.fail);
const report = { generatedAt: new Date().toISOString(), node: process.version, reps, totalTests, totalPass, totalFail, tests, micro };
if (json) { console.log(JSON.stringify(report, null, 2)); process.exit(failedFiles.length ? 1 : 0); }

console.log(`QA perf smoke — Node ${process.version} — safe offline subset (${tests.length} files)`);
console.log("Tests (each file in its own process):");
for (const t of tests) {
  const counts = t.tests == null ? `spawn error${t.timedOut ? " (TIMEOUT)" : ""} exit=${t.exit}` : `${t.pass}/${t.tests} pass, ${t.fail} fail, ${t.skipped} skipped`;
  console.log(`  ${t.exit === 0 ? "PASS" : "FAIL"} ${String(t.wallMs).padStart(5)}ms  ${t.file}  [${counts}]`);
  for (const f of t.failed) console.log(`       ${f}`);
}
console.log(`Subset totals: ${totalPass}/${totalTests} pass, ${totalFail} fail, ${failedFiles.length} failing file(s)`);
console.log("\nMicrobenchmarks (best of " + reps + "):");
for (const m of micro) console.log(`  ${m.name.padEnd(46)} ${String(m.bestMs).padStart(8)}ms  ${String(m.perSec).padStart(10)} ops/s  (${m.checksum})`);
process.exit(failedFiles.length ? 1 : 0);
