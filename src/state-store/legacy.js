// Reads the pre-SQLite state files (tokens.json, agent-memory.json and the old usage JSONL
// queues). Each source is imported once; the files are left in place but are no longer read after
// the store records its marker, so a revoked token or cleared memory cannot come back.
import { closeSync, existsSync, openSync, readFileSync, readSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export function legacyPaths(path, env = process.env) {
  const dir = dirname(path);
  return {
    tokens: env.CODESKYDIVE_TOKENS_FILE || join(dir, "tokens.json"),
    memory: join(dir, "agent-memory.json"),
    usage: join(dir, "usage-queue.jsonl"),
    usagePending: join(dir, "usage-pending.jsonl"),
  };
}

// An old tokens.json passed where a state database path is expected: JSON content (not a SQLite
// header) redirects token helpers to the sibling state.db and imports this file once.
export function isLegacyJson(file) {
  let fd;
  try {
    fd = openSync(file, "r");
    const head = Buffer.alloc(64), n = readSync(fd, head, 0, head.length, 0);
    return /^\uFEFF?\s*\{/.test(head.toString("utf8", 0, n));
  } catch { return false; } finally { if (fd !== undefined) closeSync(fd); }
}

function readJson(file) {
  if (!file || !existsSync(file)) return null;
  const raw = readFileSync(file, "utf8").replace(/^\uFEFF/, "");
  try { return JSON.parse(raw); } catch (e) { throw new Error(`${file} is not valid JSON: ${e.message}`); }
}

export function readLegacyTokens(file) {
  const doc = readJson(file);
  if (doc === null) return null;
  if (!doc || typeof doc !== "object" || !Array.isArray(doc.tokens)) throw new Error(`${file} is not a valid tokens file`);
  return doc.tokens;
}

export function readLegacyMemory(file) {
  const doc = readJson(file);
  if (doc === null) return null;
  if (!doc || typeof doc !== "object") throw new Error(`${file} is not a valid agent memory file`);
  return { runs: Array.isArray(doc.runs) ? doc.runs : [], thread: doc.thread ?? null };
}

// Old usage queues are JSONL; each valid line becomes one opaque record.
export function readLegacyUsage(file) {
  if (!file || !existsSync(file)) return null;
  const records = [];
  const text = readFileSync(file, "utf8").replace(/^\uFEFF/, "");
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try { records.push(JSON.parse(line)); } catch { /* old queues ignored a torn line */ }
  }
  return records;
}

// Import the old files into an open StateStore. Each source gets its own marker so a token revoked
// or memory cleared in SQLite cannot be resurrected by the leftover file, and a later source (for
// example the agent memory in a different log directory) is still imported on its first start.
export function importLegacy(store, paths) {
  if (store.meta("legacy_tokens_imported_at") === null) importTokens(store, paths.tokens);
  if (store.meta("legacy_memory_imported_at") === null) importMemory(store, paths.memory);
  if (store.meta("legacy_usage_imported_at") === null) importUsage(store, paths.usage, paths.usagePending);
}

function samePath(a, b) { return resolve(a) === resolve(b); }

function importTokens(store, file) {
  if (!file || samePath(file, store.path)) return;
  let tokens;
  try { tokens = readLegacyTokens(file); } catch (e) { store.log(`state: tokens not migrated: ${e.message}`); return; }
  if (!tokens) return;
  try {
    store.write(() => {
      if (store.meta("legacy_tokens_imported_at") !== null) return;
      if (store.db.prepare("SELECT count(*) AS n FROM tokens").get().n === 0) store.writeTokens(tokens);
      store.setMeta("legacy_tokens_imported_at", new Date().toISOString());
    });
  } catch (e) { store.log(`state: tokens not migrated: ${e.message}`); }
}

function importMemory(store, file) {
  if (!file || samePath(file, store.path)) return;
  let doc;
  try { doc = readLegacyMemory(file); } catch (e) { store.log(`state: memory not migrated: ${e.message}`); return; }
  if (!doc) return;
  try {
    store.write(() => {
      if (store.meta("legacy_memory_imported_at") !== null) return;
      if (store.db.prepare("SELECT count(*) AS n FROM runs").get().n === 0 && doc.runs.length) store.writeRuns(doc.runs);
      if (doc.thread?.id && !store.meta("current_thread")) store.putThread(doc.thread);
      store.setMeta("legacy_memory_imported_at", new Date().toISOString());
    });
  } catch (e) { store.log(`state: memory not migrated: ${e.message}`); }
}

function importUsage(store, file, pending) {
  let queue, held;
  try {
    queue = file && !samePath(file, store.path) ? readLegacyUsage(file) : null;
    held = pending && !samePath(pending, store.path) ? readLegacyUsage(pending) : null;
  } catch (e) { store.log(`state: usage not migrated: ${e.message}`); return; }
  if (!queue && !held) return;
  try {
    store.write(() => {
      if (store.meta("legacy_usage_imported_at") !== null) return;
      for (const r of queue ?? []) store.putUsage(r, "queue");
      for (const r of held ?? []) store.putUsage(r, "pending");
      store.setMeta("legacy_usage_imported_at", new Date().toISOString());
    });
  } catch (e) { store.log(`state: usage not migrated: ${e.message}`); }
}
