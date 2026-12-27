// Input-mode policy (`input-policy.json` + env + HTTP) and the system_input permission class.
// Every state read/write goes to a temp dir; no real keys, no real service, no GUI.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_INPUT_POLICY, get, getInputPolicy, INPUT_MODES, normalize, normalizeMode, normalizeSystemInput,
  read, readInputPolicyFile, set, setInputPolicy, SYSTEM_INPUT_MODES,
} from "../src/executor/input-policy.js";
import { MODES as PERM_MODES, classifyRisk, criticalPoint, evaluatePermission, getPermissionMode, setPermissionMode } from "../src/agent/permission-policy.js";
import { createPermissionBroker } from "../src/agent/permission-broker.js";
import { permissionHttpRoute } from "../src/agent/permission-http.js";
import { makeReq, makeRes, resJson } from "./win-test-helpers.mjs";

const dirs = [];
function tmpDir() { const dir = mkdtempSync(join(tmpdir(), "osd-input-policy-")); dirs.push(dir); return dir; }
after(() => { for (const dir of dirs) { try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } } });

const CLEAN_ENV = {}; // no env overrides

test("policy defaults: auto + ask when the file and env are absent", () => {
  const dir = tmpDir();
  assert.deepEqual(DEFAULT_INPUT_POLICY, { mode: "auto", systemInput: "ask" });
  assert.deepEqual(get({ stateDir: dir, env: CLEAN_ENV }), { mode: "auto", systemInput: "ask" });
  assert.deepEqual(getInputPolicy({ stateDir: dir, env: CLEAN_ENV }), { mode: "auto", systemInput: "ask" });
  assert.deepEqual(read({ stateDir: dir, env: CLEAN_ENV }), { mode: "auto", systemInput: "ask" });
  assert.deepEqual(readInputPolicyFile({ stateDir: dir, env: CLEAN_ENV }), { mode: "auto", systemInput: "ask" });
});

test("normalize is tolerant; invalid fields fall back to base/defaults", () => {
  assert.equal(normalizeMode("Background"), "background");
  assert.equal(normalizeMode("physical"), "system");
  assert.equal(normalizeMode("nope"), null);
  assert.equal(normalizeSystemInput("ALLOW"), "allow");
  assert.equal(normalizeSystemInput("nope"), null);
  assert.deepEqual(normalize(null), { mode: "auto", systemInput: "ask" });
  assert.deepEqual(normalize({ mode: "background", systemInput: "bogus" }), { mode: "background", systemInput: "ask" });
  assert.deepEqual(normalize({ mode: "bogus" }, { mode: "system", systemInput: "deny" }), { mode: "system", systemInput: "deny" });
});

test("file persistence is merged, atomic and tolerant; invalid writes are rejected", () => {
  const dir = tmpDir();
  const file = join(dir, "input-policy.json");
  assert.deepEqual(setInputPolicy({ mode: "background" }, { stateDir: dir, env: CLEAN_ENV }), { mode: "background", systemInput: "ask" });
  assert.deepEqual(get({ stateDir: dir, env: CLEAN_ENV }), { mode: "background", systemInput: "ask" });
  assert.deepEqual(setInputPolicy({ systemInput: "allow" }, { stateDir: dir, env: CLEAN_ENV }), { mode: "background", systemInput: "allow" });
  assert.deepEqual(set({ mode: "system" }, { stateDir: dir, env: CLEAN_ENV }), { mode: "system", systemInput: "allow" });
  const saved = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(saved.mode, "system");
  assert.equal(saved.systemInput, "allow");
  assert.equal(typeof saved.updatedAt, "number");
  assert.throws(() => setInputPolicy({ mode: "bogus" }, { stateDir: dir, env: CLEAN_ENV }), (e) => e.status === 400 && e.extra.valid.includes("background"));
  assert.throws(() => setInputPolicy({ systemInput: "maybe" }, { stateDir: dir, env: CLEAN_ENV }), (e) => e.status === 400);
  assert.throws(() => setInputPolicy({}, { stateDir: dir, env: CLEAN_ENV }), (e) => e.status === 400);
  assert.deepEqual(get({ stateDir: dir, env: CLEAN_ENV }), { mode: "system", systemInput: "allow" });
  writeFileSync(file, "{corrupt", "utf8");
  assert.deepEqual(get({ stateDir: dir, env: CLEAN_ENV }), { mode: "auto", systemInput: "ask" });
  writeFileSync(file, JSON.stringify({ mode: "nope", systemInput: "allow" }), "utf8");
  assert.deepEqual(get({ stateDir: dir, env: CLEAN_ENV }), { mode: "auto", systemInput: "allow" });
});

test("env overrides win over the file; invalid env values are ignored", () => {
  const dir = tmpDir();
  writeFileSync(join(dir, "input-policy.json"), JSON.stringify({ mode: "background", systemInput: "allow" }));
  assert.deepEqual(get({ stateDir: dir, env: { CODESKYDIVE_INPUT_MODE: "system", CODESKYDIVE_SYSTEM_INPUT: "deny" } }), { mode: "system", systemInput: "deny" });
  assert.deepEqual(get({ stateDir: dir, env: { OPENSKYDIVE_INPUT_MODE: "auto", OPENSKYDIVE_SYSTEM_INPUT: "ask" } }), { mode: "auto", systemInput: "ask" });
  assert.deepEqual(get({ stateDir: dir, env: { CODESKYDIVE_INPUT_MODE: "bogus", CODESKYDIVE_SYSTEM_INPUT: "" } }), { mode: "background", systemInput: "allow" });
  assert.deepEqual(INPUT_MODES, ["auto", "background", "system"]);
  assert.deepEqual(SYSTEM_INPUT_MODES, ["ask", "allow", "deny"]);
});

test("HTTP route GET/POST /agent/input-policy returns {ok, mode, systemInput} and validates", async () => {
  const dir = tmpDir();
  const runs = {};
  const call = async (method, path, body) => {
    const req = makeReq({ method, path, body });
    const res = makeRes();
    const handled = await permissionHttpRoute(req, res, new URL(path, "http://h"), runs, body, { stateDir: dir });
    return { handled, status: res.status, body: resJson(res) };
  };
  let r = await call("GET", "/agent/input-policy");
  assert.equal(r.handled, true);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true, mode: "auto", systemInput: "ask" });
  r = await call("POST", "/agent/input-policy", { mode: "background" });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true, mode: "background", systemInput: "ask" });
  assert.equal(get({ stateDir: dir, env: CLEAN_ENV }).mode, "background");
  r = await call("POST", "/agent/input-policy", { systemInput: "allow" });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true, mode: "background", systemInput: "allow" });
  r = await call("POST", "/agent/input-policy", { mode: "bogus" });
  assert.equal(r.status, 400);
  assert.equal(r.body.ok, false);
  r = await call("POST", "/agent/input-policy", { systemInput: "sometimes" });
  assert.equal(r.status, 400);
  r = await call("POST", "/agent/input-policy", {});
  assert.equal(r.status, 400);
  r = await call("GET", "/agent/input-policy");
  assert.deepEqual(r.body, { ok: true, mode: "background", systemInput: "allow" });
  assert.equal(PERM_MODES.includes("ask-risky"), true, "execution-permission modes stay untouched");
});

test("permission policy: system_input is high risk and critical; protected floor still wins", () => {
  const action = { kind: "system_input", app: "note.exe", description: "Allow system mouse/keyboard and foreground control for this run?", label: "type physical" };
  assert.equal(classifyRisk(action), "high");
  assert.equal(criticalPoint(action), true);
  assert.equal(evaluatePermission(action, { mode: "ask-risky" }).decision, "ask");
  assert.equal(evaluatePermission(action, { mode: "always-ask" }).decision, "ask");
  assert.equal(evaluatePermission(action, { mode: "allow-all" }).decision, "allow");
  const protectedAction = { kind: "system_input", app: "1password.exe", label: "type physical" };
  assert.equal(classifyRisk(protectedAction), "protected");
  const first = evaluatePermission(protectedAction, { mode: "ask-risky" });
  assert.equal(first.decision, "deny");
  const rescued = evaluatePermission(protectedAction, { mode: "allow-all", sessionAllowed: new Set([first.category]) });
  assert.equal(rescued.decision, "deny", "session grant cannot bypass the protected floor");
});

test("broker: system_input asks in ask-risky, auto-allows in allow-all, reuses session grants", async () => {
  const dir = tmpDir();
  const events = [];
  const broker = createPermissionBroker({ timeoutMs: 2000, policyDir: dir, emitEvent: (e) => events.push(e) });
  const action = { kind: "system_input", app: "note.exe", description: "Allow system mouse/keyboard and foreground control for this run?", label: "click background route needs focus" };
  const p1 = broker.request(action, { runId: "run-1" });
  assert.equal(broker.list().length, 1, "ask-risky prompts for system input");
  const card = broker.list()[0];
  assert.equal(card.actionKind, "system_input");
  assert.equal(card.app, "note.exe");
  assert.equal(card.risk, "high");
  assert.equal(card.label, "click background route needs focus");
  assert.ok(events.some((e) => e.type === "permission_request" && e.actionKind === "system_input"));
  broker.decide({ approval_id: card.approval_id, allow: true, scope: "session" });
  assert.equal((await p1).allow, true);
  const reused = await broker.request(action, { runId: "run-1" });
  assert.equal(reused.allow, true, "session grant reused without a prompt");
  assert.equal(broker.list().length, 0);
  const other = broker.request(action, { runId: "run-2" });
  assert.equal(broker.list().length, 1, "another run still asks");
  broker.cancelAll("cleanup");
  assert.equal((await other).allow, false);

  setPermissionMode("allow-all", { stateDir: dir });
  assert.equal(getPermissionMode({ stateDir: dir }), "allow-all");
  const immediate = await broker.request(action, { runId: "run-3" });
  assert.deepEqual(immediate, { allow: true });
  assert.equal(PERM_MODES.length, 3);
});
