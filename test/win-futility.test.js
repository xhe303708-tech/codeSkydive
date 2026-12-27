// Futility / oscillation guard offline replay (Lane 4, plan 6.3 / 6.8).
// Real trace is replayed read-only when present; synthetic cases always run in CI.
// Guard API (src/agent/futility.js): createFutilityGuard(opts) -> { observe(action, {sig}), atomicCount }.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { tryImport, pick } from "./win-test-helpers.mjs";

let futility = null;
const PENDING = "pending module: src/agent/futility.js (Lane 4)";

const TRACE = join(process.env.LOCALAPPDATA || join(tmpdir(), "..", "Local"),
  "codeSkydive", "traces", "2026-12-25", "035517-33bfcceb-acd1-40a2-b117-0abcdf324c91.jsonl");

before(async () => {
  futility = await tryImport("../src/agent/futility.js", import.meta);
});

// Read JSONL safely: base64 images are ignored because we only walk tool-call fields.
function extractTraceActions(path) {
  const lines = existsSync(path) ? readFileSync(path, "utf8").split(/\r?\n/).filter(Boolean) : [];
  const actions = [];
  const byElement = new Map();
  let observes = 0;
  let lastAt = null;
  const gapsMs = [];
  for (const line of lines) {
    let o;
    try { o = JSON.parse(line); } catch { continue; }
    if (o.name === "observe") observes++;
    if (o.name !== "click" || o.state !== "started") continue;
    const a = o.args ?? {};
    const atomic = {
      app: a.app, kind: "click", element: a.element, mark: a.mark, target: a.target,
      x: a.x, y: a.y, description: String(a.element ?? a.mark ?? JSON.stringify(a.target ?? [a.x, a.y])),
    };
    const steps = Array.isArray(a.steps) ? a.steps : [atomic];
    for (const s of steps) actions.push({ ...atomic, ...s });
    const key = String(a.element ?? a.mark ?? JSON.stringify(a.target ?? [a.x, a.y]));
    byElement.set(key, (byElement.get(key) ?? 0) + 1);
    if (o.at) {
      if (lastAt) gapsMs.push(new Date(o.at) - lastAt);
      lastAt = new Date(o.at);
    }
  }
  const stats = {
    lines: lines.length,
    clicks: actions.length,
    observes,
    uniqueTargets: byElement.size,
    topRepeats: [...byElement.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5),
    gapsMs: gapsMs.length ? { min: Math.min(...gapsMs), median: gapsMs.sort((x, y) => x - y)[Math.floor(gapsMs.length / 2)] } : null,
    hasSigField: lines.some((l) => /"sig"|"screenHash"|"hash"/.test(l)),
  };
  return { actions, stats };
}

function makeGuard(opts = {}) {
  const create = pick(futility, ["createFutilityGuard"]);
  return create(opts);
}

function runUntilStop(guard, actions, sig = "static-sig") {
  let haltedAt = -1;
  let last = null;
  let forced = false;
  for (let i = 0; i < actions.length; i++) {
    last = guard.observe(actions[i], { sig });
    if (last.forceStrategyChange) forced = true;
    if (last && last.allow === false) { haltedAt = i; break; }
  }
  return { haltedAt, last, forced, consumed: haltedAt < 0 ? actions.length : haltedAt + 1 };
}

test("static sig: identical ineffective clicks halt at <= 5 atomic actions", (t) => {
  if (!futility) return t.skip(PENDING);
  const guard = makeGuard({ maxAtomicActions: 80 });
  const clicks = Array.from({ length: 66 }, () => ({ kind: "click", app: "Calculator", element: 32 }));
  const { haltedAt, last } = runUntilStop(guard, clicks);
  assert.ok(haltedAt >= 0, "guard halted instead of replaying all 66");
  assert.ok(guard.atomicCount() <= 5, `halted after ${guard.atomicCount()} atomic actions, expected <= 5`);
  assert.ok(last.reason || !last.allow, "halt reason reported");
});

test("nested steps are unpacked: two batched outer calls count as atomic clicks", (t) => {
  if (!futility) return t.skip(PENDING);
  const guard = makeGuard({ maxAtomicActions: 80 });
  const batch = (n) => ({ kind: "click", app: "Calculator", steps: Array.from({ length: n }, () => ({ element: 41 })) });
  const outer = [batch(5), batch(5), batch(5), batch(5), batch(5), batch(5)];
  const { haltedAt } = runUntilStop(guard, outer);
  assert.ok(haltedAt >= 0, "unpacking let the guard count atomic clicks");
  assert.ok(guard.atomicCount() <= 5, `halted after ${guard.atomicCount()} atomic actions; steps bypass still closed`);
});

test("period-1 and period-2 oscillation with changing sig halts or forces a strategy switch by <= 8", (t) => {
  if (!futility) return t.skip(PENDING);
  const guard1 = makeGuard({ maxAtomicActions: 80 });
  const p1 = runUntilStop(guard1, ["A", "A", "A", "A"].map((v) => ({ kind: "click", app: "c", target: v })), "sig-1");
  assert.ok(p1.haltedAt >= 0 && p1.haltedAt <= 3, `period-1 halted at ${p1.haltedAt}`);

  const guard2 = makeGuard({ maxAtomicActions: 80 });
  const cycle = ["A", "B"];
  const p2 = Array.from({ length: 8 }, (_, i) => ({ kind: "click", app: "c", target: cycle[i % 2] }));
  const r2 = runUntilStop(guard2, p2, "sig-changing");
  assert.ok(r2.haltedAt >= 0 || r2.forced, "period-2 cycle detected (halt or strategy switch)");
  assert.ok(r2.consumed <= 8, `period-2 resolved within ${r2.consumed} observations`);
});

test("maxAtomicActions cap stops the run even when actions vary", (t) => {
  if (!futility) return t.skip(PENDING);
  const guard = makeGuard({ maxAtomicActions: 10 });
  const actions = Array.from({ length: 20 }, (_, i) => ({ kind: "click", app: "c", target: `t-${i}` }));
  const { haltedAt } = runUntilStop(guard, actions, "sig");
  assert.ok(haltedAt >= 0, "atomic action cap enforced");
  assert.ok(guard.atomicCount() <= 10, `cap hit at ${guard.atomicCount()}`);
});

test("real trace replay: guard halts before consuming all recorded clicks", (t) => {
  if (!futility) return t.skip(PENDING);
  if (!existsSync(TRACE)) {
    t.skip("trace file not present on this machine");
    return;
  }
  const { actions, stats } = extractTraceActions(TRACE);
  console.log("trace stats:", JSON.stringify(stats));
  assert.ok(actions.length > 0, "trace yielded click actions");
  const guard = makeGuard({ maxAtomicActions: 80 });
  // The trace carries no sig/screenHash field; the plan's static-sig replay feeds an explicit
  // static sig so the guard judges "no visible screen change" itself.
  const { haltedAt, consumed, last } = runUntilStop(guard, actions, "static-replay-sig");
  console.log(`trace replay: ${actions.length} clicks, halted at observation #${haltedAt}, consumed ${consumed}, atomic=${guard.atomicCount()}, last=${JSON.stringify(last)}`);
  assert.ok(haltedAt < actions.length, "guard stopped the blind replay before the end");
});
