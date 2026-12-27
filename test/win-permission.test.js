// Permission policy + broker + HTTP route contracts (Lane 4, plan 6.3 / 6.8).
// Every state read/write goes to a temp dir; the real <stateDir>/execution-permission.json
// is never touched.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { tryImport, pick, makeReq, makeRes, resJson, tmpStateDir } from "./win-test-helpers.mjs";

let policy = null;
let brokerMod = null;
let httpMod = null;
const PENDING_POLICY = "pending module: src/agent/permission-policy.js (Lane 4)";
const PENDING_BROKER = "pending module: src/agent/permission-broker.js (Lane 4)";

const tmp = tmpStateDir();
after(() => tmp.cleanup());

const PATH = (dir) => join(dir, "execution-permission.json");

const LOW = [{ kind: "click" }, { kind: "scroll" }, { kind: "type", text: "hello" }, { kind: "open_app" }, { kind: "wait" }, { kind: "screenshot" }];
const HIGH = [{ kind: "submit", app: "mail" }, { kind: "delete" }, { kind: "shell" }, { kind: "send", app: "chat" }];
const PROTECTED = [{ kind: "type", target: { isPassword: true } }, { kind: "type", field: "password" }, { kind: "read", target: { isPassword: true } }];

before(async () => {
  policy = await tryImport("../src/agent/permission-policy.js", import.meta);
  brokerMod = await tryImport("../src/agent/permission-broker.js", import.meta);
  httpMod = await tryImport("../src/agent/permission-http.js", import.meta);
});

test("default mode absent or corrupt file is ask-risky; invalid set is rejected and not persisted", (t) => {
  if (!policy) return t.skip(PENDING_POLICY);
  const get = pick(policy, ["getPermissionMode"]);
  const set = pick(policy, ["setPermissionMode"]);
  assert.equal(get({ stateDir: tmp.dir }), "ask-risky");
  writeFileSync(PATH(tmp.dir), "{not json", "utf8");
  assert.equal(get({ stateDir: tmp.dir }), "ask-risky", "corrupt file falls back to default");
  if (set) {
    assert.throws(() => set("bogus", { stateDir: tmp.dir }), /mode|invalid/i);
    assert.equal(get({ stateDir: tmp.dir }), "ask-risky", "invalid mode was not persisted");
    set("allow-all", { stateDir: tmp.dir });
    assert.equal(get({ stateDir: tmp.dir }), "allow-all");
    set("ask-risky", { stateDir: tmp.dir });
  }
});

test("risk classifier: password fields are protected; ordinary gestures are low", (t) => {
  if (!policy) return t.skip(PENDING_POLICY);
  const classify = pick(policy, ["classifyRisk"]);
  if (!classify) return t.skip("classifyRisk not exported");
  for (const a of LOW) assert.equal(classify(a), "low", JSON.stringify(a));
  for (const a of HIGH) assert.equal(classify(a), "high", JSON.stringify(a));
  for (const a of PROTECTED) assert.equal(classify(a), "protected", JSON.stringify(a));
});

test("policy matrix: low/high/protected across always-ask, ask-risky, allow-all", (t) => {
  if (!policy) return t.skip(PENDING_POLICY);
  const evaluate = pick(policy, ["evaluatePermission"]);
  if (!evaluate) return t.skip("evaluatePermission not exported");
  const cases = [
    ["always-ask", { low: "ask", high: "ask", protected: "deny" }],
    ["ask-risky", { low: "allow", high: "ask", protected: "deny" }],
    ["allow-all", { low: "allow", high: "allow", protected: "deny" }],
  ];
  for (const [mode, expected] of cases) {
    for (const a of LOW) assert.equal(evaluate(a, { mode }).decision, expected.low, `${mode} ${JSON.stringify(a)}`);
    for (const a of HIGH) assert.equal(evaluate(a, { mode }).decision, expected.high, `${mode} ${JSON.stringify(a)}`);
    for (const a of PROTECTED) assert.equal(evaluate(a, { mode }).decision, expected.protected, `${mode} ${JSON.stringify(a)}`);
  }
});

test("sessionAllowed category grant lets a later high-risk action through without asking", (t) => {
  if (!policy) return t.skip(PENDING_POLICY);
  const evaluate = pick(policy, ["evaluatePermission"]);
  const high = { kind: "submit", app: "mail" };
  const first = evaluate(high, { mode: "ask-risky" });
  assert.equal(first.decision, "ask");
  const sessionAllowed = new Set([first.category]);
  const again = evaluate(high, { mode: "ask-risky", sessionAllowed });
  assert.equal(again.decision, "allow", "session grant honoured");
});

function makeBroker() {
  if (!brokerMod) return null;
  const create = pick(brokerMod, ["createPermissionBroker"]);
  if (!create) return null;
  const events = [];
  const broker = create({ timeoutMs: 45000, policyDir: tmp.dir, emitEvent: (ev) => events.push(ev) });
  return { broker, events };
}

test("broker: allow immediate, protected denied immediately, ask registers a pending approval", async (t) => {
  if (!brokerMod) return t.skip(PENDING_BROKER);
  const { broker, events } = makeBroker();
  const low = await broker.request({ kind: "click", app: "calc" }, { runId: "r1" });
  assert.deepEqual(low, { allow: true });
  const denied = await broker.request({ kind: "type", target: { isPassword: true } }, { runId: "r1" });
  assert.equal(denied.allow, false);
  const pending = broker.request({ kind: "submit", app: "mail" }, { runId: "r1" });
  assert.ok(pending instanceof Promise, "ask action awaits a decision");
  const ev = events.find((e) => e.type === "permission_request");
  assert.ok(ev && ev.approval_id, "permission_request event carries approval_id");
  assert.equal(broker.list().length, 1);
  broker.decide({ approval_id: ev.approval_id, allow: true, scope: "once" });
  const result = await pending;
  assert.equal(result.allow, true);
  assert.equal(broker.list().length, 0);
});

test("broker: session scope grant covers subsequent same-category high-risk action", async (t) => {
  if (!brokerMod) return t.skip(PENDING_BROKER);
  const { broker } = makeBroker();
  const high = { kind: "send", app: "chat" };
  const p1 = broker.request(high, { runId: "r2" });
  const ev = broker.list()[0];
  assert.ok(ev);
  broker.decide({ approval_id: ev.approval_id, allow: true, scope: "session" });
  await p1;
  const p2 = await broker.request(high, { runId: "r2" });
  assert.equal(p2.allow, true, "session grant reused");
});

test("broker: timeout resolves allow:false and emits permission_resolved", async (t) => {
  if (!brokerMod) return t.skip(PENDING_BROKER);
  const events = [];
  const create = pick(brokerMod, ["createPermissionBroker"]);
  const broker = create({ timeoutMs: 50, policyDir: tmp.dir, emitEvent: (ev) => events.push(ev) });
  const pending = broker.request({ kind: "delete" }, { runId: "r3" });
  const result = await pending;
  assert.equal(result.allow, false);
  assert.ok(events.some((e) => e.type === "permission_resolved" && e.allow === false), "timeout resolved event");
});

test("broker: cancelAll resolves pending approvals allow:false", async (t) => {
  if (!brokerMod) return t.skip(PENDING_BROKER);
  const create = pick(brokerMod, ["createPermissionBroker"]);
  const broker = create({ timeoutMs: 45000, policyDir: tmp.dir, emitEvent: () => {} });
  const pending = broker.request({ kind: "shell" }, { runId: "r4" });
  broker.cancelAll("run stopped");
  const result = await pending;
  assert.equal(result.allow, false);
  assert.equal(broker.list().length, 0);
});

test("HTTP routes: GET works before the POST/405 branch, mode persists, decide resolves pending", async (t) => {
  if (!httpMod) return t.skip("pending module: src/agent/permission-http.js (Lane 4)");
  const route = pick(httpMod, ["permissionHttpRoute", "permissionRoute", "route"]);
  if (!route) return t.skip("no exported permission route found");
  const getBroker = pick(httpMod, ["getBrokerForRuns"]);
  const runs = {};
  const broker = getBroker ? getBroker(runs) : null;

  // Redirect platform.stateDir() to the temp dir for this test so the persisted mode
  // never lands in the real state folder.
  const realLocal = process.env.LOCALAPPDATA;
  const realPermDir = process.env.CODESKYDIVE_PERMISSION_STATE_DIR;
  process.env.LOCALAPPDATA = tmp.dir;
  process.env.CODESKYDIVE_PERMISSION_STATE_DIR = tmp.dir;
  try {
    const call = async (method, path, body) => {
      const req = makeReq({ method, path, body });
      const res = makeRes();
      await route(req, res, new URL(path, "http://h"), runs);
      return { status: res.status, body: resJson(res) };
    };

    let r = await call("GET", "/agent/permission");
    assert.notEqual(r.status, 405, "GET /agent/permission not swallowed by POST check");
    assert.equal(r.status, 200);
    r = await call("GET", "/agent/permission/pending");
    assert.notEqual(r.status, 405);
    assert.equal(r.status, 200);

    r = await call("POST", "/agent/permission", { mode: "allow-all" });
    assert.equal(r.status, 200);
    r = await call("POST", "/agent/permission", { mode: "bogus" });
    assert.equal(r.status, 400, "invalid mode rejected");
    r = await call("GET", "/agent/permission");
    assert.equal(r.body.mode, "allow-all");
    r = await call("POST", "/agent/permission", { mode: "ask-risky" });
    assert.equal(r.status, 200);

    if (broker) {
      const pending = broker.request({ kind: "shell" }, { runId: "r5" });
      const approval = broker.list()[0];
      const id = approval?.approval_id ?? approval?.id;
      r = await call("POST", "/agent/permission/decide", { approval_id: id, allow: true, scope: "once" });
      assert.equal(r.status, 200);
      const result = await pending;
      assert.equal(result.allow, true);
      r = await call("GET", "/agent/permission/pending");
      assert.equal(r.body.pending.length, 0);
    }
  } finally {
    if (realLocal == null) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = realLocal;
    if (realPermDir == null) delete process.env.CODESKYDIVE_PERMISSION_STATE_DIR;
    else process.env.CODESKYDIVE_PERMISSION_STATE_DIR = realPermDir;
  }
});
