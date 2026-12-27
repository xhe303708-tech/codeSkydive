// RunToolbox <-> permission broker boundary for system input: one system_input approval per run,
// cached grants, session reuse, exec signal propagation and clickMarkCall signal forwarding.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RunToolbox } from "../src/agent/run-tools.js";
import { createPermissionBroker } from "../src/agent/permission-broker.js";
import { currentInputContext } from "../src/executor/input-context.js";

async function withDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), "osd-input-agent-"));
  try { return await fn(dir); } finally { try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } }
}

test("RunToolbox.authorizeSystemInput asks the broker with kind system_input and caches the grant", async () => {
  await withDir(async (dir) => {
    const broker = createPermissionBroker({ timeoutMs: 2000, policyDir: dir });
    const tb = new RunToolbox({ id: "run-1", permissionBroker: broker });
    const ctl = new AbortController();
    const pending = tb.authorizeSystemInput({ app: "note.exe", op: "type", mode: "auto", reason: "type will use physical foreground delivery" }, ctl.signal);
    assert.equal(broker.list().length, 1, "system input opens one approval card");
    const card = broker.list()[0];
    assert.equal(card.actionKind, "system_input");
    assert.equal(card.app, "note.exe");
    assert.equal(card.description, "Allow system mouse/keyboard and foreground control for this run?");
    assert.equal(card.label, "type will use physical foreground delivery");
    assert.equal(card.run_id, "run-1");
    assert.equal(card.risk, "high");
    broker.decide({ approval_id: card.approval_id, allow: true, scope: "session" });
    assert.deepEqual(await pending, { allow: true });
    assert.equal(tb.systemInputGranted, true);
    // Cached per RunToolbox instance: no second prompt even for another reason.
    const again = await tb.authorizeSystemInput({ app: "note.exe", op: "click", reason: "click background route needs focus" }, ctl.signal);
    assert.deepEqual(again, { allow: true });
    assert.equal(broker.list().length, 0);
    // Session-scoped approval is reused by a fresh RunToolbox for the same run id.
    const tb2 = new RunToolbox({ id: "run-1", permissionBroker: broker });
    const reused = await tb2.authorizeSystemInput({ app: "note.exe", op: "click", reason: "click" }, ctl.signal);
    assert.deepEqual(reused, { allow: true });
    assert.equal(broker.list().length, 0, "session grant covers the new toolbox without a prompt");
    // Another run still prompts.
    const tb3 = new RunToolbox({ id: "run-2", permissionBroker: broker });
    const p3 = tb3.authorizeSystemInput({ app: "note.exe", op: "click", reason: "click" }, ctl.signal);
    assert.equal(broker.list().length, 1);
    broker.decide({ approval_id: broker.list()[0].approval_id, allow: false });
    assert.equal((await p3).allow, false);
    assert.equal(tb3.systemInputGranted, false, "denial is never cached as a grant");
  });
});

test("RunToolbox.withInput exposes authorize/signal through currentInputContext", async () => {
  await withDir(async (dir) => {
    const broker = createPermissionBroker({ timeoutMs: 2000, policyDir: dir });
    const tb = new RunToolbox({ id: "run-ctx", permissionBroker: broker });
    const ctl = new AbortController();
    const pending = tb.withInput(async () => {
      const ctx = currentInputContext();
      assert.equal(ctx.signal, ctl.signal);
      assert.equal(typeof ctx.authorize, "function");
      return ctx.authorize({ app: "calc.exe", op: "click", mode: "auto", reason: "click background route needs focus" });
    }, ctl.signal);
    assert.equal(broker.list().length, 1);
    const card = broker.list()[0];
    assert.equal(card.actionKind, "system_input");
    assert.equal(card.app, "calc.exe");
    assert.equal(card.label, "click background route needs focus");
    assert.equal(card.run_id, "run-ctx");
    broker.decide({ approval_id: card.approval_id, allow: true, scope: "once" });
    assert.deepEqual(await pending, { allow: true });
    assert.equal(tb.systemInputGranted, true);
    // A second request inside the same toolbox uses the cached grant; scope "once" still works.
    const second = await tb.withInput(() => currentInputContext().authorize({ app: "calc.exe", op: "type", mode: "auto", reason: "again" }), ctl.signal);
    assert.deepEqual(second, { allow: true });
    assert.equal(broker.list().length, 0);
  });
});

test("RunToolbox system-input prompt is settled by the run signal and never cached as allowed", async () => {
  await withDir(async (dir) => {
    const broker = createPermissionBroker({ timeoutMs: 2000, policyDir: dir });
    const tb = new RunToolbox({ id: "run-abort", permissionBroker: broker });
    const ctl = new AbortController();
    const pending = tb.authorizeSystemInput({ app: "note.exe", op: "type", reason: "physical" }, ctl.signal);
    assert.equal(broker.list().length, 1);
    ctl.abort();
    const res = await pending;
    assert.equal(res.allow, false);
    assert.equal(res.reason, "aborted");
    assert.equal(tb.systemInputGranted, false);
    assert.equal(broker.list().length, 0);
  });
});

test("RunToolbox.clickMarkCall forwards the call signal to the executor click", async () => {
  const savedRoute = process.env.CODESKYDIVE_CLICK_ROUTE;
  delete process.env.CODESKYDIVE_CLICK_ROUTE;
  try {
    const seen = [];
    const x = {
      lastToken: () => undefined,
      async click(app, target, opts) { seen.push({ app, target, opts }); return "clicked"; },
    };
    const run = {
      id: "run-click", permissionBroker: createPermissionBroker({ timeoutMs: 50 }),
      rt: { engine: { x } }, emit() {}, agent: "planner", latest: new Map(),
    };
    const tb = new RunToolbox(run);
    const ctl = new AbortController();
    const out = await tb.clickMarkCall({ clickMark: 4, captureId: "cap-1" }, { app: "note.exe" }, ctl.signal);
    assert.match(out.text, /^ok: clicked/);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].app, "note.exe");
    assert.deepEqual(seen[0].target, { mark: 4 });
    assert.equal(seen[0].opts.signal, ctl.signal, "clickMarkCall passes signal in click opts");
    assert.equal(seen[0].opts.route, "background");
  } finally {
    if (savedRoute === undefined) delete process.env.CODESKYDIVE_CLICK_ROUTE; else process.env.CODESKYDIVE_CLICK_ROUTE = savedRoute;
  }
});

test("RunToolbox.authorizeSystemInput denies without a prompt in the protected floor", async () => {
  await withDir(async (dir) => {
    const broker = createPermissionBroker({ timeoutMs: 2000, policyDir: dir });
    const tb = new RunToolbox({ id: "run-protected", permissionBroker: broker });
    const res = await tb.authorizeSystemInput({ app: "1password.exe", op: "type", reason: "physical" });
    assert.equal(res.allow, false);
    assert.equal(broker.list().length, 0, "protected apps never open an approval card");
    assert.equal(tb.systemInputGranted, false);
  });
});
