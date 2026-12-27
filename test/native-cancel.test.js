// Per-owner helper channels and the cooperative cancel/quarantine protocol of NativeClient.
import { test } from "node:test";
import assert from "node:assert/strict";
import { NativeClient, ConnectionLost } from "../src/executor/native/client.js";
import { runWithConnection } from "../src/executor/connection-context.js";
import { fakeHelper, socketPath, NO_REPLY } from "./native-fake.js";

async function waitFor(cond, ms = 2000) {
  const deadline = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error("condition not reached in time");
    await new Promise((r) => setTimeout(r, 5));
  }
}

test("owners get separate sockets and ids; explicit owner overrides the ambient context", async () => {
  const path = socketPath();
  const seen = [];
  const h = await fakeHelper(path, { ax: (req, c) => { seen.push({ id: req.id, app: req.app, c }); return { text: "ok" }; } });
  const c = new NativeClient({ path, launch: null });
  try {
    await Promise.all([
      runWithConnection("agent:a", () => c.call("ax", { app: "A" })),
      runWithConnection("agent:b", () => c.call("ax", { app: "B" })),
    ]);
    assert.equal(seen.length, 2);
    assert.notEqual(seen[0].c, seen[1].c, "each owner has its own socket");
    assert.deepEqual(seen.map((r) => r.id), [1, 1], "each owner has its own id sequence");

    await runWithConnection("agent:a", () => c.call("ax", { app: "A2" }));
    const aConn = seen.find((r) => r.app === "A").c;
    const bConn = seen.find((r) => r.app === "B").c;
    assert.equal(seen[2].c, aConn, "the same owner reuses its socket");
    assert.equal(seen[2].id, 2, "ids increment per owner channel");

    await runWithConnection("agent:a", () => c.call("ax", { app: "X" }, { owner: "agent:b" }));
    assert.equal(seen[3].c, bConn, "explicit owner wins over the ambient context");
    assert.equal(seen[3].id, 2);

    await c.call("ax", { app: "D" });
    assert.equal(seen[4].id, 1, "the default owner is a channel of its own");
    assert.notEqual(seen[4].c, aConn);
    assert.notEqual(seen[4].c, bConn);
  } finally {
    c.close();
    await h.close();
  }
});

test("abort sends a cancel control request, rejects ECANCELED quickly, and the channel keeps serving", async () => {
  const path = socketPath();
  const seen = [];
  let late = null;
  const h = await fakeHelper(path, {
    slow: (req, conn) => {
      seen.push({ op: "slow", id: req.id, conn, at: Date.now() });
      late = () => conn.write(`${JSON.stringify({ id: req.id, ok: true, late: true })}\n`);
      return NO_REPLY;
    },
    cancel: (req) => {
      seen.push({ op: "cancel", id: req.id, target: req.target, at: Date.now() });
      return { cancelled: true, finished: false, found: true, target: req.target };
    },
    ping: (req, conn) => { seen.push({ op: "ping", id: req.id, conn }); return { pong: true }; },
  });
  const c = new NativeClient({ path, launch: null, cancelGraceMs: 500 });
  try {
    const ctl = new AbortController();
    const pending = c.call("slow", { n: 1 }, { timeoutMs: 5000, signal: ctl.signal });
    await waitFor(() => seen.some((r) => r.op === "slow"));
    const t0 = Date.now();
    ctl.abort();
    await assert.rejects(pending, (e) => e.code === "ECANCELED" && e.cancelled === true && e.quarantined === false && /slow/.test(e.message));
    const elapsed = Date.now() - t0;
    assert.ok(elapsed < 250, `rejected promptly after the cancel ack (${elapsed} ms)`);

    const slow = seen.find((r) => r.op === "slow");
    const cancel = seen.find((r) => r.op === "cancel");
    assert.equal(cancel.target, slow.id, "cancel targets the original request id");
    assert.equal(cancel.id, slow.id + 1, "cancel uses a fresh control id");
    assert.ok(cancel.at >= slow.at);

    late(); // a late reply for the cancelled id must be ignored
    const pong = await c.call("ping", {});
    assert.equal(pong.pong, true);
    const ping = seen.find((r) => r.op === "ping");
    assert.equal(ping.conn, slow.conn, "the same socket serves the next call after a valid cancel ack");
    assert.equal(ping.id, cancel.id + 1);
    assert.equal(c.pending.size, 0, "no pending entry is left behind");
    assert.equal(c.connected, true);
  } finally {
    c.close();
    await h.close();
  }
});

test("a missing cancel ack quarantines the channel, fails its pending calls, and the next call reconnects", async () => {
  const path = socketPath();
  const slowReqs = [];
  const pingSockets = [];
  const h = await fakeHelper(path, {
    slow: (req, conn) => { slowReqs.push({ id: req.id, conn }); return NO_REPLY; },
    cancel: () => NO_REPLY,
    ping: (req, conn) => { pingSockets.push(conn); return { pong: true }; },
  });
  const logs = [];
  const c = new NativeClient({ path, launch: null, cancelGraceMs: 60, log: (m) => logs.push(m) });
  try {
    const ctl = new AbortController();
    const first = c.call("slow", {}, { timeoutMs: 5000, signal: ctl.signal });
    const side = c.call("slow", {});
    await waitFor(() => slowReqs.length === 2);
    const t0 = Date.now();
    ctl.abort();
    await assert.rejects(first, (e) => e.code === "ECANCELED" && e.cancelled === true && e.quarantined === true);
    assert.ok(Date.now() - t0 >= 50, "waited cancelGraceMs for the missing ack before quarantining");
    await assert.rejects(side, (e) => e instanceof ConnectionLost && /quarantined/.test(e.message));
    assert.equal(c.connected, false, "the quarantined channel is detached");
    assert.equal(c.lastQuarantine.owner, "default");
    assert.match(c.lastQuarantine.reason, /no cancel ack/);
    assert.ok(logs.some((l) => /quarantined/.test(l) && /no cancel ack/.test(l)));
    assert.equal(c.channel("default").quarantined, true);

    const pong = await c.call("ping", {});
    assert.equal(pong.pong, true);
    assert.equal(pingSockets.length, 1);
    assert.notEqual(pingSockets[0], slowReqs[0].conn, "next call opens a fresh connection");
    assert.equal(c.channel("default").quarantined, false);
    assert.equal(c.connected, true);
  } finally {
    c.close();
    await h.close();
  }
});

test("an internal timeout sends cancel with the timed-out id and rejects ETIMEDOUT", async () => {
  const path = socketPath();
  const seen = [];
  const h = await fakeHelper(path, {
    slow: (req) => { seen.push({ op: "slow", id: req.id }); return NO_REPLY; },
    cancel: (req) => { seen.push({ op: "cancel", id: req.id, target: req.target }); return { cancelled: true, finished: false, found: true, target: req.target }; },
    ping: () => ({ pong: true }),
  });
  const c = new NativeClient({ path, launch: null, cancelGraceMs: 150 });
  try {
    const t0 = Date.now();
    await assert.rejects(
      c.call("slow", {}, { timeoutMs: 40 }),
      (e) => e.code === "ETIMEDOUT" && e.cancelled === true && e.quarantined === false && /slow timed out after 40 ms/.test(e.message),
    );
    assert.ok(Date.now() - t0 < 400);
    const slow = seen.find((r) => r.op === "slow");
    const cancel = seen.find((r) => r.op === "cancel");
    assert.ok(cancel, "a cancel control request was sent on timeout");
    assert.equal(cancel.target, slow.id);
    assert.notEqual(cancel.id, slow.id);
    assert.equal((await c.call("ping", {})).pong, true, "the channel still serves after the cancel ack");
    assert.equal(c.connected, true);
  } finally {
    c.close();
    await h.close();
  }
});

test("an already-aborted signal writes nothing", async () => {
  const path = socketPath();
  const seen = [];
  const h = await fakeHelper(path, { ping: (req) => { seen.push(req); return { pong: true }; } });
  const c = new NativeClient({ path, launch: null });
  try {
    const ctl = new AbortController();
    ctl.abort();
    await assert.rejects(c.call("ping", {}, { signal: ctl.signal }), (e) => e.code === "ECANCELED" && e.cancelled === true && e.quarantined === false);
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(seen.length, 0, "no request line was written");
    assert.equal(c.channel("default").sock, null, "no connection was opened for the aborted call");
    // the client remains usable afterwards
    assert.equal((await c.call("ping", {})).pong, true);
    assert.equal(seen.length, 1);
  } finally {
    c.close();
    await h.close();
  }
});

test("aborting while the connection is still opening rejects promptly without opening a request", async () => {
  const path = socketPath();
  const c = new NativeClient({ path, launch: () => new Promise(() => {}), launchWaitMs: 60000 });
  try {
    const ctl = new AbortController();
    const pending = c.call("slow", {}, { signal: ctl.signal, timeoutMs: 60000 });
    setTimeout(() => ctl.abort(), 30);
    const t0 = Date.now();
    await assert.rejects(pending, (e) => e.code === "ECANCELED" && e.cancelled === true);
    assert.ok(Date.now() - t0 < 500, "abort rejected while the helper launch was still pending");
  } finally {
    c.close();
  }
});
