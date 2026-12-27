// JSON-lines client for the native helper's socket (docs/native-executor.md). Each connection owner
// (an agent run or MCP client) gets an independent channel: its own socket, request ids, pending
// map and cancel/quarantine state; all channels reach the same helper pipe and its shared lanes.
// Legacy fields/methods (sock, connected, open, attach, data, line, close) act on the default
// channel. `cancelGraceMs` bounds how long a cancelled/timed-out call waits for the helper's cancel
// ack before its channel is quarantined; the next call on that owner dials a fresh connection.
import { createConnection } from "node:net";
import { currentConnectionOwner, normalizeConnectionOwner } from "../connection-context.js";

export class ConnectionLost extends Error {
  constructor(msg) { super(msg); this.code = "ECONNLOST"; }
}

function canceledError(op) {
  return Object.assign(new Error(`native ${op} cancelled`), { code: "ECANCELED", cancelled: true, quarantined: false });
}

class Channel {
  constructor(owner) {
    // chunks holds the current reply line split across socket chunks (joined once at its newline).
    Object.assign(this, { owner, sock: null, opening: null, pending: new Map(), nextId: 0, chunks: [], closed: false, quarantined: false, lastQuarantine: null });
  }
  get connected() { return !!this.sock && !this.sock.destroyed; }
}

export class NativeClient {
  constructor({ path, launch = null, verify = null, killPid = (pid) => process.kill(pid, "SIGTERM"), log = () => {}, launchWaitMs = 15000, retryMs = 150, cancelGraceMs = 500 }) {
    Object.assign(this, { path, launch, verify, killPid, log, launchWaitMs, retryMs, cancelGraceMs });
    this.channels = new Map(); // owner -> Channel
    this.screenRetriedPids = new Set();
    this.lastQuarantine = null; // {owner, reason, at} of the most recent quarantined channel
  }

  channel(owner) {
    const key = normalizeConnectionOwner(owner);
    let ch = this.channels.get(key);
    if (!ch) this.channels.set(key, ch = new Channel(key));
    return ch;
  }

  // Legacy single-connection view: these refer to the default owner channel; `connected` follows
  // the ambient owner so the per-request reset() guard in lifecycle-ops works for every agent.
  get sock() { return this.channel("default").sock; }
  get connected() { return this.channel(currentConnectionOwner()).connected; }
  get opening() { return this.channel("default").opening; }
  get pending() { return this.channel("default").pending; }
  get chunks() { return this.channel("default").chunks; }
  get nextId() { return this.channel("default").nextId; }

  // Connect, launching the helper once when nothing listens.
  async open(opts = {}) { return this.openFor(this.channel("default"), opts); }
  async connect(launch) { return this.connectFor(this.channel("default"), launch); }
  attach(sock) { return this.attachTo(this.channel("default"), sock); }
  data(chunk) { this.dataOn(this.channel("default"), chunk); }
  line(raw) { this.lineOn(this.channel("default"), raw); }

  async openFor(ch, { launch = true } = {}) {
    if (ch.connected) return ch.sock;
    ch.opening ??= (async () => {
      const s = await this.connectFor(ch, launch);
      if (!this.verify || !(await this.verify(this))) return s;
      await gone(s, this.launchWaitMs);
      return this.connectFor(ch, launch);
    })().finally(() => { ch.opening = null; });
    return ch.opening;
  }

  // Dial the socket; when nothing listens, launch the helper and wait for it to answer.
  async connectFor(ch, launch) {
    try {
      return this.attachTo(ch, await dial(this.path));
    } catch (e) {
      if (!launch || !this.launch || !["ENOENT", "ECONNREFUSED"].includes(e.code)) throw e;
    }
    const t0 = Date.now();
    await this.launch();
    for (;;) {
      try {
        const s = this.attachTo(ch, await dial(this.path));
        this.log(`native: helper answered ${Date.now() - t0} ms after launch`);
        return s;
      } catch (e) {
        if (Date.now() - t0 > this.launchWaitMs) throw new Error(`native helper did not open ${this.path} within ${this.launchWaitMs} ms after launch (${e.code ?? e.message})`);
        await new Promise((r) => setTimeout(r, this.retryMs));
      }
    }
  }

  attachTo(ch, sock) {
    ch.closed = false;
    ch.quarantined = false;
    ch.sock = sock;
    ch.chunks = [];
    sock.setEncoding("utf8");
    sock.on("data", (d) => { if (ch.sock === sock) this.dataOn(ch, d); });
    sock.on("error", (e) => this.log(`native[${ch.owner}]: socket error ${e.message}`));
    sock.on("close", () => {
      if (ch.sock !== sock) return; // replaced or quarantined socket: ignore its late close
      ch.sock = null;
      ch.chunks = [];
      const waiting = [...ch.pending.values()].some((p) => p.control);
      if (waiting) this.recordQuarantine(ch, "socket closed while waiting for cancel ack");
      const msg = waiting ? "native helper connection lost while waiting for cancel ack; quarantined" : "native helper connection closed";
      this.failChannel(ch, new ConnectionLost(msg));
    });
    return sock;
  }

  // Scan each incoming chunk once and keep an unfinished line as pieces until its newline arrives.
  dataOn(ch, chunk) {
    let from = 0;
    while (from < chunk.length) {
      const nl = chunk.indexOf("\n", from);
      if (nl < 0) { ch.chunks.push(chunk.slice(from)); return; }
      let line = chunk.slice(from, nl);
      if (ch.chunks.length) { ch.chunks.push(line); line = ch.chunks.join(""); ch.chunks = []; }
      this.lineOn(ch, line);
      from = nl + 1;
    }
  }

  lineOn(ch, raw) {
    const line = raw.trim();
    if (!line) return;
    let msg;
    try { msg = JSON.parse(line); } catch { this.log(`native: unparsable reply ${line.slice(0, 200)}`); return; }
    const p = ch.pending.get(msg.id);
    if (!p) return; // late reply to a cancelled or timed-out call
    if (p.control) { p.ack(msg); return; }
    ch.pending.delete(msg.id);
    clearTimeout(p.timer);
    if (p.signal && p.onAbort) p.signal.removeEventListener("abort", p.onAbort);
    p.state = "settled";
    if (msg.ok) p.resolve(msg);
    else {
      const native = msg.error ?? ""; const cancelled = /^cancelled:/.test(native);
      p.reject(Object.assign(new Error(`native ${p.op}: ${native || "failed"}`), { native, ...(msg.code && { code: msg.code }), ...(cancelled && { code: "ECANCELED", cancelled: true }) }));
    }
  }

  failChannel(ch, err) {
    const pending = [...ch.pending.values()];
    ch.pending.clear();
    for (const p of pending) {
      if (p.control) { p.reject(err); continue; }
      clearTimeout(p.timer);
      if (p.signal && p.onAbort) p.signal.removeEventListener("abort", p.onAbort);
      p.state = "settled";
      p.reject(err);
    }
  }

  recordQuarantine(ch, reason) {
    ch.quarantined = true;
    ch.lastQuarantine = { reason, at: Date.now() };
    this.lastQuarantine = { owner: ch.owner, ...ch.lastQuarantine };
    this.log(`native[${ch.owner}]: channel quarantined: ${reason}`);
  }

  // Closes the owner's socket and fails its pending calls; the next call dials a fresh connection.
  quarantineChannel(ch, reason, sock = ch.sock) {
    this.recordQuarantine(ch, reason);
    if (ch.sock === sock) ch.sock = null;
    if (ch.sock === null) this.failChannel(ch, new ConnectionLost(`native helper connection quarantined: ${reason}`));
    // Detached and never reused; defer teardown one turn so an in-flight helper write can drain without EPIPE.
    if (sock) setImmediate(() => sock.destroy());
  }

  // One request on a channel. Rejects on {ok:false}, on timeout, on abort, or when the connection drops.
  async call(op, args = {}, { timeoutMs = 30000, launch = true, signal = null, owner = undefined, _screenRetried = false } = {}) {
    const ch = this.channel(owner ?? currentConnectionOwner() ?? "default");
    if (signal?.aborted) throw canceledError(op);
    const opening = this.openFor(ch, { launch });
    opening.catch(() => {}); // the open may finish (or fail) after an abort already rejected this call
    const sock = await untilAborted(opening, signal, op);
    if (signal?.aborted) throw canceledError(op);
    try {
      return await this.sendOn(ch, sock, op, args, { timeoutMs, signal });
    } catch (err) {
      // macOS caches CGPreflightScreenCaptureAccess() per process: if the helper started before the user
      // granted Screen Recording, restart it once so the relaunched helper picks up the new grant.
      if (!_screenRetried && launch && op !== "health" && err?.native === "permission: screen-recording") {
        const restarted = await this.restartForScreenGrant(ch, sock);
        if (restarted) return this.call(op, args, { timeoutMs, launch, signal, owner: ch.owner, _screenRetried: true });
      }
      throw err;
    }
  }

  sendOn(ch, sock, op, args, { timeoutMs, signal = null }) {
    if (signal?.aborted) return Promise.reject(canceledError(op));
    if (ch.sock !== sock || sock.destroyed) return Promise.reject(new ConnectionLost("native helper connection closed"));
    const id = ++ch.nextId;
    return new Promise((resolve, reject) => {
      const p = {
        op, id, signal, state: "pending",
        resolve: (msg) => { p.state = "settled"; resolve(msg); },
        reject: (err) => { p.state = "settled"; reject(err); },
      };
      p.onAbort = () => this.cancelPending(ch, sock, p, "ECANCELED", `native ${op} cancelled`);
      p.timer = setTimeout(() => this.cancelPending(ch, sock, p, "ETIMEDOUT", `native ${op} timed out after ${timeoutMs} ms`), timeoutMs);
      ch.pending.set(id, p);
      if (signal) signal.addEventListener("abort", p.onAbort, { once: true });
      try {
        sock.write(`${JSON.stringify({ id, op, ...args })}\n`);
      } catch (e) {
        ch.pending.delete(id);
        clearTimeout(p.timer);
        if (signal) signal.removeEventListener("abort", p.onAbort);
        p.reject(e);
      }
    });
  }

  // Sends a `cancel` control request with a fresh id on the same socket, waits up to cancelGraceMs
  // for its ack, and only then rejects the original call (with quarantined set when it was lost).
  cancelPending(ch, sock, p, code, message) {
    if (p.state !== "pending") return;
    p.state = "cancelling";
    clearTimeout(p.timer);
    if (p.signal) p.signal.removeEventListener("abort", p.onAbort);
    if (ch.pending.get(p.id) === p) ch.pending.delete(p.id);
    const err = Object.assign(new Error(message), { code, cancelled: true, quarantined: false });
    this.requestCancel(ch, sock, p.id).then(({ ok, reason }) => {
      if (!ok && !ch.closed) { err.quarantined = true; this.quarantineChannel(ch, reason, sock); }
      p.reject(err);
    });
  }

  requestCancel(ch, sock, target) {
    if (ch.sock !== sock || sock.destroyed) return Promise.resolve({ ok: false, reason: "connection closed before cancel" });
    const id = ++ch.nextId;
    return new Promise((resolve) => {
      let done = false;
      const settle = (r) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (ch.pending.get(id) === entry) ch.pending.delete(id);
        resolve(r);
      };
      const timer = setTimeout(() => settle({ ok: false, reason: `no cancel ack within ${this.cancelGraceMs} ms` }), this.cancelGraceMs);
      const entry = {
        op: "cancel", control: true, timer,
        ack: (msg) => settle(msg?.ok === true ? { ok: true } : { ok: false, reason: `cancel rejected: ${msg?.error ?? "invalid ack"}` }),
        reject: (err) => settle({ ok: false, reason: err?.message ?? "connection closed while waiting for cancel ack" }),
      };
      ch.pending.set(id, entry);
      try { sock.write(`${JSON.stringify({ id, op: "cancel", target })}\n`); }
      catch (e) { settle({ ok: false, reason: `cancel write failed: ${e.message}` }); }
    });
  }

  async restartForScreenGrant(ch, sock) {
    let pid;
    try { pid = (await this.sendOn(ch, sock, "health", {}, { timeoutMs: 3000 })).pid; } catch { return false; }
    if (!Number.isInteger(pid) || pid <= 0 || this.screenRetriedPids.has(pid)) return false;
    this.screenRetriedPids.add(pid);
    this.log(`native: helper pid ${pid} reported permission: screen-recording; restarting once to refresh TCC grant`);
    try { this.killPid(pid); } catch { return false; }
    await gone(sock, this.launchWaitMs);
    return true;
  }

  closeChannel(ch) {
    ch.closed = true; const s = ch.sock; ch.sock = null; ch.opening = null; ch.chunks = [];
    this.failChannel(ch, new ConnectionLost("native client closed"));
    if (s) s.destroy();
  }

  close() { for (const ch of this.channels.values()) this.closeChannel(ch); }
}

// Rejects with ECANCELED when `signal` aborts while `promise` (opening a connection) is pending.
function untilAborted(promise, signal, op) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(canceledError(op));
  return new Promise((resolve, reject) => {
    const onAbort = () => { signal.removeEventListener("abort", onAbort); reject(canceledError(op)); };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then((v) => { signal.removeEventListener("abort", onAbort); resolve(v); }, (e) => { signal.removeEventListener("abort", onAbort); reject(e); });
  });
}

// Resolves once sock has closed (its helper exited), or after ms.
function gone(sock, ms) {
  if (sock.destroyed) return Promise.resolve();
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    sock.once("close", () => { clearTimeout(t); resolve(); });
  });
}

function dial(path) {
  return new Promise((resolve, reject) => {
    const s = createConnection(path);
    s.once("connect", () => { s.removeListener("error", reject); resolve(s); });
    s.once("error", reject);
  });
}
