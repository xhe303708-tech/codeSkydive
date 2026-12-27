import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RunManager } from "../src/agent/runs.js";
import { RunLog } from "../src/agent/run-log.js";

test("streaming text deltas are published to SSE but do not cause a sync log write each", () => {
  const log = [];
  const rt = {
    cfg: { logDir: mkdtempSync(join(tmpdir(), "osd-log-")) },
    engine: { x: {} },
    run: (fn) => fn(),
    log: (line) => log.push(line),
  };
  const runs = new RunManager(rt, { planner: () => ({}) });
  const seen = [];
  runs.subscribe((ev) => seen.push(ev));
  runs.publish({ type: "text", run_id: "r1", delta: "hel" });
  runs.publish({ type: "text", run_id: "r1", delta: "lo" });
  runs.publish({ type: "status", run_id: "r1", state: "planning" });
  assert.deepEqual(seen.map((e) => e.type), ["text", "text", "status"]);
  assert.equal(log.some((line) => line.startsWith("agent r1 text")), false);
  assert.equal(log.some((line) => line === "agent r1 status planning"), true);
});

test("RunLog numbers events, keeps a rolling window and replays only what follows a sequence", () => {
  const log = new RunLog({ keep: 3 });
  const live = [];
  const off = log.subscribe((ev) => live.push(ev.seq));
  log.publish({ type: "a" });
  log.publish({ type: "b" });
  log.publish({ type: "c" });
  log.publish({ type: "d" });
  assert.deepEqual(log.events.map((ev) => ev.type), ["b", "c", "d"]);
  assert.deepEqual(live, [1, 2, 3, 4]);
  off();
  const late = [];
  log.subscribe((ev) => late.push(ev.seq), 2);
  assert.deepEqual(late, [3, 4]);
  log.publish({ type: "e" });
  assert.deepEqual(late, [3, 4, 5]);
});
