// Trace/log retention sweep (docs/windows-overhaul-testing.md §4.4): trims old run traces in
// `stateDir()/traces/` by age and an optional total-size cap. Pure and injectable (fs + now) so unit
// tests run against a temp dir without touching real traces. It never deletes the active/newest trace,
// the top-level index, or anything that is not a `*.jsonl` trace file.
import { existsSync, readFileSync, readdirSync, statSync, rmSync } from "node:fs";
import { join } from "node:path";
import { platform } from "./platform/index.js";
import { writeFileAtomic } from "./atomic-file.js";

export const DEFAULT_RETENTION = {
  enabled: true,
  maxAgeDays: 14,
  maxTotalBytes: 500 * 1024 * 1024, // 500 MB
};

const DAY_MS = 86_400_000;
const JSONL = /\.jsonl$/i;

/**
 * Reads the retention settings from `<stateDir>/log-retention.json`, merging defaults. A missing or
 * malformed file falls back to defaults rather than throwing.
 * @param {{ stateDir?: string }} [opts]
 */
export function readRetentionSettings({ stateDir } = {}) {
  const file = join(stateDir ?? platform.stateDir(), "log-retention.json");
  let raw = {};
  try {
    if (existsSync(file)) raw = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch { raw = {}; }
  return normalizeRetention(raw);
}

function normalizeRetention(raw) {
  const s = { ...DEFAULT_RETENTION };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return s;
  if (typeof raw.enabled === "boolean") s.enabled = raw.enabled;
  const age = Number(raw.maxAgeDays);
  if (Number.isFinite(age) && age >= 0) s.maxAgeDays = Math.round(age);
  const cap = Number(raw.maxTotalBytes);
  if (Number.isFinite(cap) && cap >= 0) s.maxTotalBytes = Math.round(cap);
  return s;
}

/** Patches and persists the retention settings atomically. */
export function writeRetentionSettings(patch, { stateDir } = {}) {
  const merged = normalizeRetention({ ...readRetentionSettings({ stateDir }), ...(patch ?? {}) });
  const file = join(stateDir ?? platform.stateDir(), "log-retention.json");
  writeFileAtomic(file, `${JSON.stringify(merged, null, 2)}\n`);
  return merged;
}

/** Recursively lists `.jsonl` files under `dir` (day folders one level down, matching traces layout). */
function listTraceFiles(dir, fileOps) {
  const out = [];
  const walk = (d, depth) => {
    let names = [];
    try { names = fileOps.readdirSync(d); } catch { return; }
    for (const n of names) {
      const p = join(d, n);
      let st;
      try { st = fileOps.statSync(p); } catch { continue; }
      if (st.isDirectory()) { if (depth > 0) walk(p, depth - 1); }
      else if (JSONL.test(n)) out.push({ path: p, bytes: st.size, mtimeMs: st.mtimeMs });
    }
  };
  walk(dir, 2);
  return out;
}

/**
 * Sweeps trace files: age-expired first, then oldest-first while the retained total exceeds the cap.
 * The active (newest) file and the top-level `index.jsonl` are always protected.
 *
 * @param {{ dir: string, maxAgeDays?: number, maxTotalBytes?: number, now?: number|(() => number),
 *   dryRun?: boolean, fileOps?: { readdirSync, statSync, rmSync } }} opts
 * @returns {{ scanned: number, kept: number, bytes: number, deleted: Array<{path: string, bytes: number}>,
 *   protected: string[] }}
 */
export function sweepTraces({ dir, maxAgeDays = DEFAULT_RETENTION.maxAgeDays,
  maxTotalBytes = DEFAULT_RETENTION.maxTotalBytes, now = Date.now, dryRun = false, fileOps } = {}) {
  const ops = fileOps ?? { readdirSync, statSync, rmSync };
  const result = { scanned: 0, kept: 0, bytes: 0, deleted: [], protected: [] };
  if (!dir || !existsSync(dir)) return result;

  const files = listTraceFiles(dir, ops);
  result.scanned = files.length;
  const nowMs = typeof now === "function" ? now() : Number(now);
  const cutMs = nowMs - maxAgeDays * DAY_MS;

  // The newest trace is the active run; the top-level index is being appended to. Both are kept.
  const newest = files.reduce((a, b) => (b.mtimeMs > (a?.mtimeMs ?? -1) ? b : a), null);
  const protectedSet = new Set(files.filter((f) => f.path === join(dir, "index.jsonl")).map((f) => f.path));
  if (newest) protectedSet.add(newest.path);
  result.protected = [...protectedSet];

  const deletable = files
    .filter((f) => !protectedSet.has(f.path))
    .sort((a, b) => a.mtimeMs - b.mtimeMs);

  const kept = [];
  const remove = (f) => {
    if (!dryRun) { try { ops.rmSync(f.path, { force: true }); } catch { /* gone */ } }
    result.deleted.push({ path: f.path, bytes: f.bytes });
  };

  for (const f of deletable) {
    if (f.mtimeMs < cutMs) remove(f);
    else kept.push(f);
  }

  let total = kept.reduce((s, f) => s + f.bytes, 0) + files
    .filter((f) => protectedSet.has(f.path))
    .reduce((s, f) => s + f.bytes, 0);
  while (total > maxTotalBytes && kept.length > 0) {
    const oldest = kept.shift();
    total -= oldest.bytes;
    remove(oldest);
  }

  result.kept = files.length - result.deleted.length;
  result.bytes = total;
  return result;
}
