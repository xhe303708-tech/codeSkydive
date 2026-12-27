// Session-grant scope, per-run broker lifecycle and permission floor contracts (Lane A).
// Every state read/write goes to a temp dir; no real keys, no real service, no GUI.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { tryImport, pick, tmpStateDir } from "./win-test-helpers.mjs";

let policy = null;
let brokerMod = null;
let RunManager = null;

const tmp = tmpStateDir("osd-perm-grants-");
after(() => tmp.cleanup());

before(async () => {
  policy = await tryImport("../src/agent/permission-policy.js", import.meta);
  brokerMod = await tryImport("../src/agent/permission-broker.js", import.meta);
  ({ RunManager } = await import("../src/agent/runs.js"));
});

function makeBroker(opts = {}) {
  const create = pick(brokerMod, ["createPermissionBroker"]);
  const events = [];
  return create({ timeoutMs: 45000, policyDir: tmp.dir, emitEvent: (e) => events.push(e), ...opts });
}

const HIGH = { kind: "send", app: "chat" };
const HIGH2 = { kind: "delete" };

test("default mode with no state file is ask-risky", () => {
  if (!policy) return;
  assert.equal(policy.getPermissionMode({ stateDir: tmp.dir }), "ask-risky");
});

test("session grant is reused for the same runId; another runId still asks; once scope does not grant", async () => {
  if (!brokerMod) return;
  const broker = makeBroker();

  const p1 = broker.request(HIGH, { runId: "rA" });
  const ev1 = broker.list()[0];
  assert.ok(ev1);
  broker.decide({ approval_id: ev1.approval_id, allow: true, scope: "allow_session" }); // alias of "session"
  await p1;

  const same = await broker.request(HIGH, { runId: "rA" });
  assert.equal(same.allow, true, "same runId reuses the session grant");

  const other = broker.request(HIGH, { runId: "rB" });
  assert.ok(other instanceof Promise, "different runId still asks");
  assert.equal(broker.list().length, 1);
  const evB = broker.list()[0];
  broker.decide({ approval_id: evB.approval_id, allow: true, scope: "once" });
  await other;

  // "once" must not leave a session grant for rB: another same-category action asks again.
  const again = broker.request(HIGH, { runId: "rB" });
  assert.ok(again instanceof Promise);
  assert.equal(broker.list().length, 1);
  broker.cancelAll("cleanup");
  await again;
});

test("releaseRun clears that run's grants; the other run's grants stay intact", async () => {
  if (!brokerMod) return;
  const broker = makeBroker();

  const seed = async (runId, action) => {
    const p = broker.request(action, { runId });
    const ev = broker.list().find((e) => e.run_id === runId);
    broker.decide({ approval_id: ev.approval_id, allow: true, scope: "session" });
    await p;
  };

  await seed("x", HIGH);
  await seed("y", HIGH2);
  assert.ok(broker.grantedFor("x").size > 0);
  assert.ok(broker.grantedFor("y").size > 0);

  broker.releaseRun("x");
  assert.equal(broker.grantedFor("x").size, 0, "x grants released");
  assert.ok(broker.grantedFor("y").size > 0, "y grants untouched");
});

test("cancelRun rejects only that run's pending; the other run's prompt stays pending and decidable", async () => {
  if (!brokerMod) return;
  const broker = makeBroker();
  const a = broker.request({ kind: "shell" }, { runId: "ra" });
  const b = broker.request({ kind: "delete" }, { runId: "rb" });
  assert.equal(broker.list().length, 2);

  const rejected = broker.cancelRun("ra", "stopped");
  assert.equal(rejected, 1);
  const resA = await a;
  assert.equal(resA.allow, false);
  assert.equal(broker.list().length, 1);

  const evB = broker.list()[0];
  assert.equal(evB.run_id, "rb");
  broker.decide({ approval_id: evB.approval_id, allow: true });
  const resB = await b;
  assert.equal(resB.allow, true);
  assert.equal(broker.list().length, 0);
});

test("cancelAll rejects every pending approval", async () => {
  if (!brokerMod) return;
  const broker = makeBroker();
  const a = broker.request({ kind: "shell" }, { runId: "ra" });
  const b = broker.request({ kind: "delete" }, { runId: "rb" });
  assert.equal(broker.list().length, 2);
  broker.cancelAll("service reset");
  const [resA, resB] = await Promise.all([a, b]);
  assert.equal(resA.allow, false);
  assert.equal(resB.allow, false);
  assert.equal(broker.list().length, 0);
});

test("abort signal settles the pending approval and removes it from the list", async () => {
  if (!brokerMod) return;
  const broker = makeBroker();
  const ctl = new AbortController();
  const p = broker.request({ kind: "shell" }, { runId: "r", signal: ctl.signal });
  assert.equal(broker.list().length, 1);
  ctl.abort();
  const res = await p;
  assert.equal(res.allow, false);
  assert.equal(broker.list().length, 0);
});

test("approval timeout settles the pending approval and removes it from the list", async () => {
  if (!brokerMod) return;
  const broker = makeBroker({ timeoutMs: 30 });
  const p = broker.request({ kind: "shell" }, { runId: "r" });
  const res = await p;
  assert.equal(res.allow, false);
  assert.equal(broker.list().length, 0);
});

const PROTECTED_ACTIONS = [
  { kind: "type", target: { isPassword: true } },
  { kind: "type", field: "password" },
  { kind: "fill_password" },
];

test("password / protected floor: never auto-allowed, never enter pending, even in allow-all", async () => {
  if (!brokerMod || !policy) return;
  const broker = makeBroker();
  for (const action of PROTECTED_ACTIONS) {
    const res = await broker.request(action, { runId: "r" });
    assert.equal(res.allow, false, JSON.stringify(action));
    assert.equal(broker.list().length, 0, "protected action must not open a prompt");
  }
  for (const action of PROTECTED_ACTIONS) {
    assert.equal(policy.evaluatePermission(action, { mode: "allow-all" }).decision, "deny", JSON.stringify(action));
  }
  // A session grant recorded for the category still cannot bypass the floor.
  const first = policy.evaluatePermission(PROTECTED_ACTIONS[0], { mode: "ask-risky" });
  const rescued = policy.evaluatePermission(PROTECTED_ACTIONS[0], {
    mode: "allow-all", sessionAllowed: new Set([first.category]),
  });
  assert.equal(rescued.decision, "deny");
});

test("RunManager cleanup releases only the named run's grants; evict releases evicted runs", async () => {
  if (!RunManager) return;
  const savedPolicyDir = process.env.CODESKYDIVE_PERMISSION_STATE_DIR;
  process.env.CODESKYDIVE_PERMISSION_STATE_DIR = tmp.dir;
  const rm = Object.create(RunManager.prototype);
  rm.runs = new Map();
  const pending = () => new Promise(() => {}); // never settles on its own in this test

  const runA = { id: "ra", closed: pending(), stop() { this.stopped = true; } };
  const runB = { id: "rb", closed: pending(), stop() { this.stopped = true; } };
  rm.runs.set("ra", runA);
  rm.runs.set("rb", runB);
  rm.watchRunPermissions(runA);
  rm.watchRunPermissions(runB);
  const broker = runA.permissionBroker;
  assert.ok(broker);

  const seed = async (runId) => {
    const p = broker.request({ kind: "shell" }, { runId });
    const ev = broker.list().find((e) => e.run_id === runId);
    broker.decide({ approval_id: ev.approval_id, allow: true, scope: "session" });
    await p;
  };
  try {
    await seed("ra");
    await seed("rb");
    assert.ok(broker.grantedFor("ra").size > 0);
    assert.ok(broker.grantedFor("rb").size > 0);

    rm.releaseRunPermissions("ra");
    assert.equal(broker.grantedFor("ra").size, 0);
    assert.ok(broker.grantedFor("rb").size > 0, "release of ra must not touch rb");

    const stopped = rm.stop("rb");
    assert.equal(stopped, runB);
    assert.equal(broker.grantedFor("rb").size, 0);

    // Eviction: fill past KEEP_RUNS, oldest entry is dropped and its grants released.
    const KEEP = 50;
    for (let i = 0; i < KEEP + 1; i++) {
      const id = `r${i}`;
      rm.runs.set(id, { id, closed: pending() });
    }
    await seed("r0");
    rm.evictOverflowRuns();
    assert.equal(rm.runs.size, KEEP);
    assert.equal(rm.runs.has("r0"), false, "oldest run evicted");
    assert.equal(broker.grantedFor("r0").size, 0);
  } finally {
    if (savedPolicyDir === undefined) delete process.env.CODESKYDIVE_PERMISSION_STATE_DIR;
    else process.env.CODESKYDIVE_PERMISSION_STATE_DIR = savedPolicyDir;
  }
});

test("watchRunPermissions releases grants once the run settles", async () => {
  if (!RunManager) return;
  const savedPolicyDir = process.env.CODESKYDIVE_PERMISSION_STATE_DIR;
  process.env.CODESKYDIVE_PERMISSION_STATE_DIR = tmp.dir;
  const rm = Object.create(RunManager.prototype);
  rm.runs = new Map();
  let settle;
  const closed = new Promise((r) => { settle = r; });
  const run = { id: "rc", closed };
  rm.watchRunPermissions(run);
  const broker = run.permissionBroker;

  try {
    const p = broker.request({ kind: "shell" }, { runId: "rc" });
    const ev = broker.list()[0];
    broker.decide({ approval_id: ev.approval_id, allow: true, scope: "session" });
    await p;
    assert.ok(broker.grantedFor("rc").size > 0);

    settle();
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(broker.grantedFor("rc").size, 0);
  } finally {
    if (savedPolicyDir === undefined) delete process.env.CODESKYDIVE_PERMISSION_STATE_DIR;
    else process.env.CODESKYDIVE_PERMISSION_STATE_DIR = savedPolicyDir;
  }
});
