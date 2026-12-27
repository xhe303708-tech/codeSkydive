import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StateStore, SCHEMA_VERSION } from "../src/state-store/index.js";
import { stateCommand } from "../src/state-store/cli.js";
import { AgentMemory } from "../src/agent/settings.js";
import { TokenStore, createToken, hashToken, listTokens, revokeToken } from "../src/tokens.js";
import { darwin } from "../src/platform/darwin.js";

const dir = () => mkdtempSync(join(tmpdir(), "osd-state-"));

test("state store migrates legacy JSON once, uses WAL and survives a restart", () => {
  const d = dir();
  const db = join(d, "state.db");
  const secret = "osd_tok_legacy";
  const oldToken = { id: "tok_legacy", name: "legacy", hash: hashToken(secret), prefix: secret.slice(0, 12), allowedApps: ["com.apple.Calculator"], createdAt: "2026-01-01T00:00:00.000Z" };
  const thread = { id: "th_old", observations: "noted", current_task: "old task", last_active: "2026-01-02T00:00:00.000Z" };
  const runs = [
    { at: "2026-01-01T00:00:01.000Z", instruction: "first", answer: "one", ok: true, state: "done", thread: "th_old" },
    { at: "2026-01-01T00:00:02.000Z", instruction: "second", answer: "two", ok: false, state: "stopped" },
  ];
  writeFileSync(join(d, "tokens.json"), JSON.stringify({ version: 1, tokens: [oldToken] }));
  writeFileSync(join(d, "agent-memory.json"), JSON.stringify({ runs, thread }));
  writeFileSync(join(d, "usage-queue.jsonl"), `${JSON.stringify({ id: "u1", kind: "run" })}\n`);
  writeFileSync(join(d, "usage-pending.jsonl"), `${JSON.stringify({ id: "u2", kind: "event" })}\n`);
  const legacy = { tokens: join(d, "tokens.json"), memory: join(d, "agent-memory.json"), usage: join(d, "usage-queue.jsonl"), usagePending: join(d, "usage-pending.jsonl") };

  const store = new StateStore(db, { legacy });
  assert.equal(store.schemaVersion, SCHEMA_VERSION);
  assert.equal(store.db.pragma("journal_mode", { simple: true }), "wal");
  assert.deepEqual(store.tokens(), [oldToken]);
  assert.deepEqual(store.runs(), runs);
  assert.deepEqual(store.thread(), thread);
  assert.deepEqual(store.usageRecords(), [{ source: "queue", record: { id: "u1", kind: "run" } }, { source: "pending", record: { id: "u2", kind: "event" } }]);
  store.close();

  const restarted = new StateStore(db, { legacy });
  assert.equal(restarted.tokens().length, 1);
  assert.equal(restarted.runs().length, 2);
  assert.equal(restarted.thread().id, "th_old");
  restarted.close();

  // The revoked token must not come back from the still-present legacy file on the next open.
  revokeToken("tok_legacy", { path: db });
  const after = new StateStore(db, { legacy });
  assert.deepEqual(after.tokens(), []);
  assert.equal(after.runs().length, 2);
  after.close();

  // Cleared memory must not come back from agent-memory.json either; imported usage stays once.
  const memStore = new StateStore(db, { legacy });
  new AgentMemory(memStore).reset();
  memStore.close();
  const cleared = new StateStore(db, { legacy });
  assert.deepEqual(cleared.runs(), []);
  assert.equal(cleared.thread(), null);
  assert.equal(cleared.usageRecords().length, 2);
  cleared.close();
});

test("tokens, run history and thread survive a restart and JSON export round-trips", () => {
  const d = dir();
  const db = join(d, "state.db");
  const store = new StateStore(db, { legacy: false });
  const created = createToken({ name: "bot", apps: ["com.apple.calculator"], path: db, os: darwin });
  const mem = new AgentMemory(store);
  mem.remember({ instruction: "first", result: { text: "done", ok: true, state: "done" }, threadId: "th_1", said: ["first", "steer"] });
  mem.saveThread({ id: "th_1", observations: "what I saw", current_task: "the task", last_active: "2026-01-03T00:00:00.000Z" });
  store.addUsage({ id: "u1" }, "queue");
  store.close();

  const restarted = new StateStore(db, { legacy: false });
  const tokens = new TokenStore(restarted);
  assert.equal(tokens.match(created.token).id, created.record.id);
  const memory = new AgentMemory(restarted);
  assert.equal(memory.load()[0].instruction, "first / steer");
  assert.equal(memory.loadThread().current_task, "the task");
  assert.deepEqual(restarted.thread().observations, "what I saw");
  const exported = restarted.exportState();
  assert.ok(!JSON.stringify(exported).includes(created.token), "plaintext token secrets are never exported");
  restarted.close();

  const copyPath = join(d, "copy.db");
  const copy = new StateStore(copyPath, { legacy: false });
  assert.deepEqual(copy.importState(exported), { tokens: 1, runs: 1, thread: 1, usage: 1 });
  assert.deepEqual(copy.exportState(), exported);
  assert.equal(new TokenStore(copy).match(created.token).id, created.record.id);
  assert.equal(new AgentMemory(copy).loadThread().id, "th_1");
  copy.close();
});

test("a legacy tokens.json passed to token helpers is imported once, then the sibling state.db is used", () => {
  const d = dir();
  const legacy = join(d, "tokens.json");
  const secret = "osd_tok_from_legacy";
  writeFileSync(legacy, JSON.stringify({ version: 1, tokens: [{ id: "tok_old", name: "old", hash: hashToken(secret), prefix: secret.slice(0, 12), allowedApps: [], createdAt: "2026-01-01T00:00:00.000Z" }] }));
  const created = createToken({ name: "new", path: legacy });
  assert.equal(listTokens(legacy).length, 2);
  const store = new TokenStore(legacy);
  assert.equal(store.match(secret).name, "old");
  assert.equal(store.match(created.token).name, "new");
  store.close();
  assert.ok(existsSync(join(d, "state.db")), "new tokens live in the sibling state database");
  assert.equal(JSON.parse(readFileSync(legacy, "utf8")).tokens.length, 1, "the legacy file is left untouched");
});

test("stateCommand exports and imports a state file", () => {
  const d = dir();
  const a = new StateStore(join(d, "a.db"), { legacy: false });
  a.updateTokens((tokens) => tokens.push({ id: "tok_1", name: "one", hash: "h", prefix: "p", allowedApps: ["com.apple.Calculator"], createdAt: "2026-01-01T00:00:00.000Z" }));
  a.saveThread({ id: "th_1", observations: "", current_task: "", last_active: "2026-01-01T00:00:00.000Z" });
  a.close();
  const file = join(d, "state.json");
  const logs = [];
  const errors = [];
  const opts = { log: (m) => logs.push(m), err: (m) => errors.push(m) };
  assert.equal(stateCommand(["export", file], { ...opts, path: join(d, "a.db") }), 0);
  assert.match(readFileSync(file, "utf8"), /"codeskydive-state"/);
  assert.equal(stateCommand(["import", file], { ...opts, path: join(d, "b.db") }), 0);
  assert.deepEqual(errors, []);
  const b = new StateStore(join(d, "b.db"), { legacy: false });
  assert.equal(b.tokens()[0].id, "tok_1");
  assert.equal(b.thread().id, "th_1");
  b.close();
  assert.equal(stateCommand(["import"], opts), 2);
});
