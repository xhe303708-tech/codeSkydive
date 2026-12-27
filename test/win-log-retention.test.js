import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sweepTraces, readRetentionSettings, writeRetentionSettings, DEFAULT_RETENTION } from "../src/log-retention.js";
import { tmpStateDir } from "./win-test-helpers.mjs";

const DAY_MS = 86_400_000;
const NOW = Date.parse("2026-12-25T12:00:00Z");

function touch(dir, rel, { bytes = 10, ageMs = 0, content } = {}) {
  const p = join(dir, rel);
  mkdirSync(join(p, ".."), { recursive: true });
  writeFileSync(p, content ?? "x".repeat(bytes));
  const t = new Date(NOW - ageMs);
  utimesSync(p, t, t);
  return p;
}

test("sweepTraces: deletes age-expired jsonl, protects index and newest", () => {
  const { dir, cleanup } = tmpStateDir("osd-ret-age-");
  try {
    const index = touch(dir, "index.jsonl", { ageMs: 3600_000 });
    const oldRun = touch(dir, "2026-11-20/old-run.jsonl", { ageMs: 30 * DAY_MS, bytes: 500 });
    const oldMcp = touch(dir, "2026-11-20/mcp.jsonl", { ageMs: 20 * DAY_MS, bytes: 300 });
    const fresh = touch(dir, "2026-12-25/fresh-run.jsonl", { ageMs: 1000, bytes: 200 });
    touch(dir, "2026-11-20/notes.txt", { ageMs: 60 * DAY_MS, bytes: 900 }); // non-trace, untouched

    const res = sweepTraces({ dir, maxAgeDays: 14, maxTotalBytes: Infinity, now: NOW });

    assert.equal(existsSync(index), true, "index.jsonl kept");
    assert.equal(existsSync(fresh), true, "newest run kept");
    assert.equal(existsSync(oldRun), false, "age-expired run deleted");
    assert.equal(existsSync(oldMcp), false, "age-expired mcp deleted");
    assert.equal(existsSync(join(dir, "2026-11-20/notes.txt")), true, "non-jsonl kept");
    assert.equal(res.deleted.length, 2);
    assert.ok(res.protected.includes(index));
    assert.ok(res.protected.includes(fresh));
  } finally { cleanup(); }
});

test("sweepTraces: size cap removes oldest first, protected files survive", () => {
  const { dir, cleanup } = tmpStateDir("osd-ret-cap-");
  try {
    touch(dir, "index.jsonl", { bytes: 100, ageMs: 3600_000 });
    const a = touch(dir, "2026-12-20/a.jsonl", { bytes: 400, ageMs: 5 * DAY_MS });
    const b = touch(dir, "2026-12-22/b.jsonl", { bytes: 400, ageMs: 3 * DAY_MS });
    const c = touch(dir, "2026-12-25/c.jsonl", { bytes: 400, ageMs: 1000 }); // newest, protected

    const res = sweepTraces({ dir, maxAgeDays: 365, maxTotalBytes: 900, now: NOW });

    assert.equal(existsSync(a), false, "oldest removed first");
    assert.equal(existsSync(b), true);
    assert.equal(existsSync(c), true, "newest protected");
    assert.equal(res.deleted.length, 1);
  } finally { cleanup(); }
});

test("sweepTraces: dryRun reports deletions but removes nothing", () => {
  const { dir, cleanup } = tmpStateDir("osd-ret-dry-");
  try {
    touch(dir, "index.jsonl", { bytes: 10 });
    touch(dir, "2026-11-20/old.jsonl", { ageMs: 60 * DAY_MS, bytes: 100 });

    const res = sweepTraces({ dir, maxAgeDays: 14, now: NOW, dryRun: true });

    assert.equal(res.deleted.length, 1);
    assert.ok(existsSync(join(dir, "2026-11-20/old.jsonl")), "dry run leaves file on disk");
  } finally { cleanup(); }
});

test("sweepTraces: missing dir and non-jsonl-only dir return empty", () => {
  const { dir, cleanup } = tmpStateDir("osd-ret-miss-");
  rmSync(dir, { recursive: true, force: true });
  let res = sweepTraces({ dir, now: NOW });
  assert.equal(res.scanned, 0);
  mkdirSync(dir, { recursive: true });
  touch(dir, "report.md", { bytes: 5 });
  res = sweepTraces({ dir, now: NOW });
  assert.equal(res.scanned, 0);
  cleanup();
});

test("retention settings: defaults, atomic patch round-trip, malformed file falls back", () => {
  const { dir, cleanup } = tmpStateDir("osd-ret-set-");
  try {
    const def = readRetentionSettings({ stateDir: dir });
    assert.deepEqual(def, DEFAULT_RETENTION);

    const saved = writeRetentionSettings({ maxAgeDays: 7, enabled: false }, { stateDir: dir });
    assert.equal(saved.maxAgeDays, 7);
    assert.equal(saved.enabled, false);
    assert.equal(saved.maxTotalBytes, DEFAULT_RETENTION.maxTotalBytes);

    const back = readRetentionSettings({ stateDir: dir });
    assert.equal(back.maxAgeDays, 7);
    assert.equal(back.enabled, false);

    writeFileSync(join(dir, "log-retention.json"), "{not json");
    const fb = readRetentionSettings({ stateDir: dir });
    assert.deepEqual(fb, DEFAULT_RETENTION);
  } finally { cleanup(); }
});
