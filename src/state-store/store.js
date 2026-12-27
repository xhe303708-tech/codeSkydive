// The local state database: one SQLite file (WAL) for tokens, run history, the current thread and
// imported usage records. Migrations run once through PRAGMA user_version; legacy JSON is imported
// once per source. exportState/importState carry a versioned JSON document for backup and migration.
import Database from "better-sqlite3";
import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { platform } from "../platform/index.js";
import { SCHEMA_VERSION, MIGRATIONS } from "./migrations.js";
import { importLegacy, legacyPaths } from "./legacy.js";

export const DEFAULT_STATE_FILE = "state.db", EXPORT_FORMAT = "codeskydive-state";

export const defaultStatePath = (env = process.env, os = platform) =>
  env.CODESKYDIVE_STATE_FILE ||
  (env.CODESKYDIVE_LOG_DIR ? join(env.CODESKYDIVE_LOG_DIR, DEFAULT_STATE_FILE) : (os.statePath?.() ?? join(os.stateDir(), DEFAULT_STATE_FILE)));

export const defaultLegacyTokensPath = (path, env = process.env) => env.CODESKYDIVE_TOKENS_FILE || join(dirname(path), "tokens.json");

const tokenFromRow = (r) => {
  let allowedApps = [];
  try { allowedApps = JSON.parse(r.allowed_apps); } catch { /* a corrupt list reads as none */ }
  return { id: r.id, name: r.name, hash: r.hash, prefix: r.prefix, allowedApps: Array.isArray(allowedApps) ? allowedApps : [], createdAt: r.created_at };
};
const runFromRow = (r) => ({ at: r.at, instruction: r.instruction, answer: r.answer, ok: !!r.ok, state: r.state, ...(r.thread_id ? { thread: r.thread_id } : {}) });

export class StateStore {
  /**
   * @param {string} [path]
   * @param {{ legacy?: ({ tokens?: string, memory?: string, usage?: string, usagePending?: string } | false | null), log?: (message: string) => void }} [options]
   */
  constructor(path = defaultStatePath(), { legacy = null, log = () => {} } = {}) {
    this.path = path;
    this.log = log;
    this.closed = false;
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path);
    this.db.pragma("busy_timeout = 5000");
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("synchronous = NORMAL");
    this.db.pragma("foreign_keys = ON");
    this.migrate();
    this.secure();
    if (legacy !== false && path !== ":memory:") {
      importLegacy(this, { ...legacyPaths(path), ...(legacy || {}) });
      this.secure();
    }
  }

  get schemaVersion() { return this.db.pragma("user_version", { simple: true }); }

  migrate() {
    const from = this.schemaVersion;
    if (from > SCHEMA_VERSION) throw new Error(`${this.path}: state schema ${from} is newer than this build (${SCHEMA_VERSION})`);
    for (let v = from; v < MIGRATIONS.length; v++) {
      this.db.transaction(() => {
        if (this.schemaVersion > v) return; // another process migrated while we waited
        MIGRATIONS[v](this.db);
        this.db.pragma(`user_version = ${v + 1}`);
      }).immediate();
    }
    if (this.schemaVersion !== SCHEMA_VERSION) throw new Error(`${this.path}: expected state schema ${SCHEMA_VERSION}, found ${this.schemaVersion}`);
  }

  // Token hashes live in the database: keep the database and its WAL sidecars private to the user.
  secure() {
    if (this.path === ":memory:") return;
    for (const f of [this.path, `${this.path}-wal`, `${this.path}-shm`, `${this.path}-journal`]) {
      try { if (existsSync(f)) chmodSync(f, 0o600); } catch { /* best effort: Windows has no POSIX mode */ }
    }
  }

  write(fn) {
    const out = this.db.transaction(fn).immediate();
    this.secure();
    return out;
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }

  meta(key) { return this.db.prepare("SELECT value FROM meta WHERE key = ?").get(key)?.value ?? null; }
  setMeta(key, value) { this.db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, String(value)); }

  tokens() {
    return this.db.prepare("SELECT id, name, hash, prefix, allowed_apps, created_at FROM tokens ORDER BY rowid").all().map(tokenFromRow);
  }

  updateTokens(change) {
    return this.write(() => {
      const tokens = this.tokens();
      change(tokens);
      this.writeTokens(tokens);
      return tokens;
    });
  }

  writeTokens(tokens) {
    this.db.prepare("DELETE FROM tokens").run();
    const insert = this.db.prepare("INSERT INTO tokens (id, name, hash, prefix, allowed_apps, created_at) VALUES (?, ?, ?, ?, ?, ?)");
    for (const t of tokens) insert.run(t.id, t.name, t.hash, t.prefix, JSON.stringify(t.allowedApps ?? []), t.createdAt);
  }

  runs(limit = 0) {
    const rows = limit > 0
      ? this.db.prepare("SELECT at, instruction, answer, ok, state, thread_id FROM runs ORDER BY id DESC LIMIT ?").all(limit).reverse()
      : this.db.prepare("SELECT at, instruction, answer, ok, state, thread_id FROM runs ORDER BY id ASC").all();
    return rows.map(runFromRow);
  }

  addRun(entry, keep = 8) {
    return this.write(() => {
      this.insertRun(entry);
      if (keep > 0) this.db.prepare("DELETE FROM runs WHERE id NOT IN (SELECT id FROM runs ORDER BY id DESC LIMIT ?)").run(keep);
    });
  }

  insertRun(entry) {
    this.db.prepare("INSERT INTO runs (at, instruction, answer, ok, state, thread_id) VALUES (?, ?, ?, ?, ?, ?)")
      .run(entry.at ?? new Date().toISOString(), String(entry.instruction ?? ""), entry.answer ?? null, entry.ok ? 1 : 0, entry.state ?? null, entry.thread ?? null);
  }

  writeRuns(runs) {
    this.db.exec("DELETE FROM runs");
    for (const r of runs) this.insertRun(r);
  }

  thread() {
    const id = this.meta("current_thread");
    if (!id) return null;
    return this.db.prepare("SELECT id, observations, current_task, last_active FROM threads WHERE id = ?").get(id) || null;
  }

  saveThread(thread) { return this.write(() => this.putThread(thread)); }

  putThread(thread) {
    this.db.prepare("INSERT INTO threads (id, observations, current_task, last_active) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET observations = excluded.observations, current_task = excluded.current_task, last_active = excluded.last_active")
      .run(thread.id, thread.observations ?? "", thread.current_task ?? "", thread.last_active ?? null);
    this.db.prepare("DELETE FROM threads WHERE id <> ?").run(thread.id);
    this.setMeta("current_thread", thread.id);
  }

  replaceMemory({ runs = [], thread = null } = {}) { return this.write(() => this.putMemory(runs, thread)); }

  putMemory(runs, thread) {
    this.db.exec("DELETE FROM runs; DELETE FROM threads; DELETE FROM meta WHERE key = 'current_thread'");
    for (const r of runs) this.insertRun(r);
    if (thread?.id) this.putThread(thread);
  }

  resetMemory() {
    return this.write(() => this.db.exec("DELETE FROM runs; DELETE FROM threads; DELETE FROM meta WHERE key = 'current_thread'"));
  }

  usageRecords() {
    return this.db.prepare("SELECT source, record FROM usage_records ORDER BY id").all().map((r) => {
      let record = r.record;
      try { record = JSON.parse(r.record); } catch { /* keep the raw text of a corrupt record */ }
      return { source: r.source, record };
    });
  }

  addUsage(record, source = "usage") { return this.write(() => this.putUsage(record, source)); }

  putUsage(record, source) {
    this.db.prepare("INSERT INTO usage_records (source, record) VALUES (?, ?)").run(source, JSON.stringify(record ?? null));
  }

  // A consistent snapshot of everything the state database stores, except schema and import markers.
  exportState() {
    return this.db.transaction(() => ({
      format: EXPORT_FORMAT,
      version: SCHEMA_VERSION,
      tokens: this.tokens(),
      runs: this.runs(),
      thread: this.thread(),
      usage: this.usageRecords(),
    })).deferred();
  }

  importState(doc) {
    if (!doc || doc.format !== EXPORT_FORMAT) throw new Error("not a codeSkydive state export");
    const version = Number(doc.version);
    if (!Number.isInteger(version) || version < 1 || version > SCHEMA_VERSION) throw new Error(`unsupported state export version ${doc.version}`);
    const tokens = Array.isArray(doc.tokens) ? doc.tokens : [];
    const runs = Array.isArray(doc.runs) ? doc.runs : [];
    const usage = Array.isArray(doc.usage) ? doc.usage : [];
    if (doc.thread != null && (typeof doc.thread !== "object" || !doc.thread.id)) throw new Error("state export has an invalid thread");
    return this.write(() => {
      this.db.exec("DELETE FROM tokens; DELETE FROM runs; DELETE FROM threads; DELETE FROM usage_records; DELETE FROM meta WHERE key = 'current_thread'");
      this.writeTokens(tokens);
      for (const r of runs) this.insertRun(r);
      if (doc.thread) this.putThread(doc.thread);
      for (const u of usage) this.putUsage(u?.record ?? null, String(u?.source ?? "usage"));
      return { tokens: tokens.length, runs: runs.length, thread: doc.thread ? 1 : 0, usage: usage.length };
    });
  }
}
