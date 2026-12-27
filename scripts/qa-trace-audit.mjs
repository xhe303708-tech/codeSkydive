#!/usr/bin/env node
// Read-only QA audit of codeSkydive traces and timing logs. It never starts the service, never
// touches the network and never prints instruction text, tool arguments or raw error notes:
// only event types/states, durations, counters, file names and redacted categories.
//
// Usage:
//   node scripts/qa-trace-audit.mjs [--day YYYY-MM-DD] [--logs <state dir>] [--traces <traces dir>]
//                                   [--gap-ms 1500] [--json] [--runs]
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const opt = (name, fallback = null) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : fallback;
};
if (flag("help") || argv.includes("-h")) {
  console.log("node scripts/qa-trace-audit.mjs [--day YYYY-MM-DD] [--logs DIR] [--traces DIR] [--gap-ms N] [--json] [--runs]");
  process.exit(0);
}

const home = homedir();
const stateDir = opt("logs", process.env.CODESKYDIVE_STATE_DIR || process.env.OPENSKYDIVE_STATE_DIR
  || (process.platform === "win32" ? join(process.env.LOCALAPPDATA || join(home, "AppData", "Local"), "codeSkydive")
    : join(home, ".local", "state", "openskydive")));
const tracesDir = opt("traces", join(stateDir, "traces"));
const gapMs = Number(opt("gap-ms", 1500)) || 1500;
const TERMINAL = new Set(["done", "error", "stopped"]);
const DAY_DIR = /^\d{4}-\d{2}-\d{2}$/;

const stats = (values) => {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return { n: 0, min: null, p50: null, p90: null, max: null, mean: null };
  const q = (p) => v[Math.min(v.length - 1, Math.floor(p * (v.length - 1)))];
  return { n: v.length, min: v[0], p50: q(0.5), p90: q(0.9), max: v.at(-1), mean: Math.round(v.reduce((s, x) => s + x, 0) / v.length) };
};
const ms = (a, b) => (a && b && Number.isFinite(Date.parse(a)) && Number.isFinite(Date.parse(b)) ? Date.parse(b) - Date.parse(a) : null);
const label = (e) => `${e.type}${e.state ? `:${e.state}` : ""}${e.name ? `(${e.name})` : ""}`;
const short = (v) => (v == null ? "-" : `${v}ms`);

function readJsonl(file) {
  const events = [];
  let bad = 0;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    if (!line.trim()) continue;
    try { events.push(JSON.parse(line)); } catch { bad++; }
  }
  return { events, bad };
}

function errorCategory(note) {
  const s = String(note ?? "");
  if (/permission:\s*elevated|elevated/i.test(s)) return "elevated_permission";
  if (/timed? ?out|aborted due to timeout/i.test(s)) return "timeout";
  if (/no page for it appeared/i.test(s)) return "open_app_unverified";
  if (/needs-focus|user-busy/i.test(s)) return "focus_or_busy";
  if (/^error:/i.test(s)) return "error_other";
  if (/^failed:/i.test(s)) return "failed_other";
  return "other";
}

function summarizeRun(file, events) {
  const start = events.find((e) => e.type === "run_start");
  const final = events.find((e) => e.type === "final");
  const last = events.at(-1);
  const statuses = events.filter((e) => e.type === "status");
  const terminal = statuses.filter((s) => TERMINAL.has(s.state));
  const tools = events.filter((e) => e.type === "tool");
  const turns = events.filter((e) => e.type === "turn");
  const firstTool = events.find((e) => e.type === "tool" && e.state === "started");
  const firstStep = events.find((e) => e.type === "step" || e.type === "approach");
  const gaps = [];
  for (let i = 1; i < events.length; i++) {
    const d = ms(events[i - 1].at, events[i].at);
    if (d != null && d >= gapMs) gaps.push({ ms: d, between: `${label(events[i - 1])} -> ${label(events[i])}`, at: events[i].at });
  }
  gaps.sort((a, b) => b.ms - a.ms);
  let adjacentPlanning = 0, longestPlanningRun = 0, currentPlanningRun = 0;
  for (let i = 0; i < events.length; i++) {
    const isPlanning = events[i].type === "status" && events[i].state === "planning";
    if (!isPlanning) { currentPlanningRun = 0; continue; }
    currentPlanningRun++;
    longestPlanningRun = Math.max(longestPlanningRun, currentPlanningRun);
    if (i > 0 && events[i - 1].type === "status" && events[i - 1].state === "planning") adjacentPlanning++;
  }
  const failed = tools.filter((t) => t.state === "failed");
  const errors = {};
  for (const f of failed) { const k = errorCategory(f.note); errors[k] = (errors[k] || 0) + 1; }
  // Trace lines omit run_id (one file per run), so closure is about the last event being a terminal status.
  const closed = !!final && !!last && last.type === "status" && TERMINAL.has(last.state);
  return {
    file: basename(file), run: start?.run_id?.slice(0, 8) ?? "?", at: start?.at ?? events[0]?.at ?? null,
    durationMs: ms(start?.at, (final ?? last)?.at), final: !!final, finalOk: final?.ok ?? null,
    lastType: last?.type ?? null, lastState: last?.state ?? null, lastMessage: typeof last?.message === "string" ? last.message.slice(0, 40) : null, lastEventAt: last?.at ?? null,
    closed, statuses: statuses.length, terminalStatuses: terminal.length, planningStatuses: statuses.filter((s) => s.state === "planning").length,
    adjacentPlanning, longestPlanningRun,
    tools: tools.filter((t) => t.state === "started").length, toolFailures: failed.length, errorCategories: errors,
    toolMs: tools.filter((t) => Number.isFinite(t.ms)).map((t) => t.ms),
    steps: events.filter((e) => e.type === "step").length, approaches: events.filter((e) => e.type === "approach").length,
    firstToolMs: ms(start?.at, firstTool?.at), firstStepMs: ms(start?.at, firstStep?.at),
    turns: turns.length, interruptedTurns: turns.filter((t) => t.interrupted).length,
    turnFirstTokenMs: turns.map((t) => t.first_token_ms), turnMs: turns.map((t) => t.ms),
    maxGap: gaps[0] ?? null, gaps: gaps.slice(0, 3),
  };
}

function auditTraces() {
  const days = existsSync(tracesDir) ? readdirSync(tracesDir).filter((n) => DAY_DIR.test(n)).sort() : [];
  const day = opt("day", days.at(-1) ?? null);
  const dayDirs = [];
  for (const d of days) {
    const dir = join(tracesDir, d);
    let runs = 0, missingFinal = 0, notClosed = 0, adjacentPlanning = 0;
    for (const f of readdirSync(dir).filter((x) => x.endsWith(".jsonl") && x !== "mcp.jsonl" && x !== "lifecycle.jsonl").sort()) {
      const r = summarizeRun(join(dir, f), readJsonl(join(dir, f)).events);
      if (!r.at) continue;
      runs++;
      if (!r.final) missingFinal++;
      if (r.final && !r.closed) notClosed++;
      adjacentPlanning += r.adjacentPlanning;
    }
    dayDirs.push({ day: d, runs, missingFinal, finalWithoutTerminalLast: notClosed, adjacentPlanning });
  }
  if (!day) return { tracesDir, days: dayDirs, day: null, runs: [], summary: null };
  const dir = join(tracesDir, day);
  const runs = [];
  let parseErrors = 0;
  for (const f of existsSync(dir) ? readdirSync(dir).filter((x) => x.endsWith(".jsonl") && x !== "mcp.jsonl" && x !== "lifecycle.jsonl").sort() : []) {
    const { events, bad } = readJsonl(join(dir, f));
    parseErrors += bad;
    const r = summarizeRun(f, events);
    if (r.at) runs.push(r);
  }
  runs.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const okRuns = runs.filter((r) => r.finalOk === true);
  const failedRuns = runs.filter((r) => r.final && r.finalOk === false);
  const errorTotals = {};
  for (const r of runs) for (const [k, n] of Object.entries(r.errorCategories)) errorTotals[k] = (errorTotals[k] || 0) + n;
  const topGaps = runs.filter((r) => r.maxGap).map((r) => ({ run: r.run, file: r.file, at: r.maxGap.at, ms: r.maxGap.ms, between: r.maxGap.between })).sort((a, b) => b.ms - a.ms).slice(0, 10);
  const summary = {
    runs: runs.length, parseErrors,
    withFinal: runs.filter((r) => r.final).length,
    finalOk: okRuns.length, finalNotOk: failedRuns.length,
    missingFinal: runs.filter((r) => !r.final).map((r) => ({ file: r.file, run: r.run, at: r.at, durationMs: r.durationMs, last: `${r.lastType}:${r.lastState}`, lastMessage: r.lastMessage, lastAt: r.lastEventAt })),
    finalWithoutTerminalLast: runs.filter((r) => r.final && !r.closed),
    planningStatuses: runs.reduce((s, r) => s + r.planningStatuses, 0),
    adjacentPlanningPairs: runs.reduce((s, r) => s + r.adjacentPlanning, 0),
    runsWithAdjacentPlanning: runs.filter((r) => r.adjacentPlanning > 0).length,
    longestPlanningBurst: Math.max(0, ...runs.map((r) => r.longestPlanningRun)),
    runDurationMs: stats(runs.map((r) => r.durationMs)),
    firstToolMs: stats(runs.map((r) => r.firstToolMs)),
    firstStepMs: stats(runs.map((r) => r.firstStepMs)),
    turnFirstTokenMs: stats(runs.flatMap((r) => r.turnFirstTokenMs)),
    turnMs: stats(runs.flatMap((r) => r.turnMs)),
    toolMs: stats(runs.flatMap((r) => r.toolMs)),
    firstToolMsOkRuns: stats(okRuns.map((r) => r.firstToolMs)),
    firstStepMsOkRuns: stats(okRuns.map((r) => r.firstStepMs)),
    toolFailures: runs.reduce((s, r) => s + r.toolFailures, 0),
    toolFailureCategories: errorTotals,
    topGaps,
  };
  return { tracesDir, days: dayDirs, day, runs, summary };
}

function localBounds(day) {
  const start = new Date(`${day}T00:00:00`);
  return [start.getTime(), start.getTime() + 86400000];
}

function auditLogs(day) {
  const file = join(stateDir, "codeskydive.log");
  if (!day || !existsSync(file)) return { file, present: false, day, linesInDay: 0, voice: null, intentMsBy: {} };
  const [from, to] = localBounds(day);
  const re = /^(\S+)\s+(\d+)\s+(.*)$/;
  const voice = { speechBeganMs: [], firstWordsMs: [], earlyOpenMs: [] };
  const intent = {};
  const addIntent = (by, value) => { (intent[by] ||= []).push(value); };
  let linesInDay = 0;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = re.exec(line);
    if (!m) continue;
    const t = Date.parse(m[1]);
    if (!(t >= from && t < to)) continue;
    linesInDay++;
    const message = m[3];
    let mm;
    if ((mm = /^voice: speech began on \S+ (\d+) ms into the take/.exec(message))) voice.speechBeganMs.push(+mm[1]);
    else if ((mm = /^voice: first words on \S+ (\d+) ms after speech began/.exec(message))) voice.firstWordsMs.push(+mm[1]);
    else if ((mm = /^voice early: opened .+ in (\d+) ms from/.exec(message))) voice.earlyOpenMs.push(+mm[1]);
    else if ((mm = /^agent intent (?:instruction|ignored) by ([a-z]+)(?: action)? (\d+)ms/.exec(message))) addIntent(mm[1], +mm[2]);
    else if ((mm = /^agent intent (?:instruction|ignored) by ([a-z]+)/.exec(message))) addIntent(mm[1], null);
  }
  const fmt = (a) => ({ n: a.length, min: a.length ? Math.min(...a) : null, p50: stats(a).p50, p90: stats(a).p90, max: a.length ? Math.max(...a) : null, mean: stats(a).mean });
  const intents = {};
  for (const [by, values] of Object.entries(intent)) {
    // Split fast (>0-99 ms, zero-cost fallbacks/fast paths) from slow (>=100 ms) so the mean/p50
    // of timed model/fallback calls is not hidden by the many zero-cost no-model entries.
    const slow = values.filter((v) => v != null && v >= 100);
    const fast = values.length - slow.length;
    intents[by] = { calls: values.length, ...fmt(slow), fast };
  }
  return {
    file, present: true, day, linesInDay,
    voice: { speechBeganMs: fmt(voice.speechBeganMs), firstWordsMs: fmt(voice.firstWordsMs), earlyOpenMs: fmt(voice.earlyOpenMs) },
    intentMsBy: intents,
  };
}

const report = { generatedAt: new Date().toISOString(), gapMs, stateDir, ...auditTraces() };
report.logs = auditLogs(report.day);
if (flag("json")) { console.log(JSON.stringify(report, null, 2)); process.exit(0); }

const s = report.summary;
console.log(`QA trace audit — day ${report.day ?? "(none)"} — traces ${report.tracesDir}`);
console.log("Days:", report.days.map((d) => `${d.day} runs=${d.runs} missingFinal=${d.missingFinal} adjacentPlanning=${d.adjacentPlanning}`).join(" | ") || "(none)");
if (!s) process.exit(0);
console.log(`\nRuns: ${s.runs} | final ok=${s.finalOk} final not-ok=${s.finalNotOk} | with final=${s.withFinal} | missing final=${s.missingFinal.length} | final without terminal last=${s.finalWithoutTerminalLast.length} | parse errors=${s.parseErrors}`);
console.log(`Planning: status=${s.planningStatuses} | back-to-back planning pairs=${s.adjacentPlanningPairs} in ${s.runsWithAdjacentPlanning} runs | longest burst=${s.longestPlanningBurst}`);
console.log(`Run duration: ${JSON.stringify(s.runDurationMs)}`);
console.log(`Start->first tool: ${JSON.stringify(s.firstToolMs)}`);
console.log(`Start->first step/approach: ${JSON.stringify(s.firstStepMs)}`);
console.log(`Turn first_token_ms: ${JSON.stringify(s.turnFirstTokenMs)}`);
console.log(`Turn ms: ${JSON.stringify(s.turnMs)}`);
console.log(`Tool ms: ${JSON.stringify(s.toolMs)}`);
console.log(`Tool failures: ${s.toolFailures} ${JSON.stringify(s.toolFailureCategories)}`);
console.log("\nMissing final events:");
for (const m of s.missingFinal) console.log(`  ${m.file} run=${m.run} start=${m.at} lastEvent=${m.durationMs}ms last=${m.last}${m.lastMessage ? ` "${m.lastMessage}"` : ""}`);
console.log("\nLargest event gaps:");
for (const g of s.topGaps) console.log(`  ${g.ms}ms ${g.at} ${g.between} run=${g.run} ${g.file}`);
const logs = report.logs;
if (logs.present) {
  console.log(`\nTiming log ${logs.file} (local day ${logs.day}, ${logs.linesInDay} lines):`);
  console.log(`  voice first words after speech began: ${JSON.stringify(logs.voice.firstWordsMs)}`);
  console.log(`  voice speech-began offset into take:  ${JSON.stringify(logs.voice.speechBeganMs)}`);
  console.log(`  voice early open latency:             ${JSON.stringify(logs.voice.earlyOpenMs)}`);
  console.log("  intent verdict ms by path:");
  for (const [by, v] of Object.entries(logs.intentMsBy)) console.log(`    ${by.padEnd(9)} ${JSON.stringify(v)}`);
} else if (!logs.present) console.log(`\n(no codeskydive.log under ${report.stateDir})`);
if (flag("runs")) {
  console.log("\nPer-run:");
  for (const r of report.runs) {
    console.log(`  ${r.at?.slice(11, 19)}Z ${r.run} closed=${r.closed} dur=${short(r.durationMs)} final=${r.final ? (r.finalOk ? "ok" : "not-ok") : "MISSING"} firstTool=${short(r.firstToolMs)} firstStep=${short(r.firstStepMs)} planning=${r.planningStatuses} bursts=${r.adjacentPlanning} tools=${r.tools} fail=${r.toolFailures} maxGap=${r.maxGap ? `${r.maxGap.ms}ms(${r.maxGap.between})` : "-"} last=${r.lastType}:${r.lastState}`);
  }
}
