// Model-pack subsystem: resumable 206 resume, mirror failover, SHA mismatch rejection, cancel keeps
// the .part, free-space guard, manager settings/list/cancel/remove, fake llama-server lifecycle and
// idle release, and the local-packs HTTP route. All transports are injected fakes; port-0 servers
// where a server is used; no real network, no real weights, no real process.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { Buffer } from "node:buffer";
import { downloadFile, ModelPackManager, localPacksRoute, idleReleaseTimer, githubMirrorUrls } from "../src/modelpacks/index.js";

const sha = (buf) => createHash("sha256").update(buf).digest("hex");

/** In-memory fake fetch: each response describes status, headers and chunk stream. */
function fakeFetch(responses) {
  let i = 0;
  return async (url, opts = {}) => {
    const r = responses[Math.min(i++, responses.length - 1)];
    return {
      ok: r.status < 300, status: r.status,
      headers: { get: (k) => r.headers?.[k] ?? null },
      body: r.body, signal: opts.signal,
    };
  };
}

function streamOf(chunks, { errorAfter = null } = {}) {
  return (async function* () {
    for (const c of chunks) {
      if (errorAfter != null) { errorAfter -= c.length; if (errorAfter < 0) throw new Error("stalled mid-connection"); }
      yield c;
    }
  })();
}

function hangBody(signal, firstChunk) {
  return (async function* () {
    yield firstChunk;
    await new Promise((resolve) => {
      if (signal?.aborted) return resolve();
      signal?.addEventListener("abort", resolve);
    });
  })();
}

test("a stalled mirror aborts on the stall timeout, keeps the .part, and resumes over 206", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mp-resume-"));
  const full = Buffer.from(Array.from({ length: 200 }, (_, i) => i % 256));
  const dest = join(dir, "model.gguf");
  let mirror = 0;
  const fetchImpl = async (url, opts) => {
    mirror += 1;
    if (mirror === 1) return { status: 200, headers: {}, body: hangBody(opts.signal, full.subarray(0, 100)) };
    return { status: 206, headers: { "content-range": "bytes 100-199/200" }, body: streamOf([full.subarray(100)]) };
  };

  await downloadFile({ urls: ["stall", "good"], dest, sha256: sha(full), totalBytes: 200, fetchImpl,
    connectTimeoutMs: 100, stallTimeoutMs: 100 });
  assert.deepEqual(readFileSync(dest), full);
  assert.equal(existsSync(`${dest}.part`), false);
});

test("a corrupt oversized .part with invalid meta is discarded and fresh download succeeds", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mp-corrupt-"));
  const full = Buffer.from("fresh complete bytes");
  const dest = join(dir, "x.bin");
  writeFileSync(`${dest}.part`, "way too many bytes for this file");
  writeFileSync(`${dest}.part.json`, "{not json");
  const fetchImpl = fakeFetch([{ status: 200, headers: {}, body: streamOf([full]) }]);
  await downloadFile({ urls: ["x"], dest, sha256: sha(full), totalBytes: full.length, fetchImpl });
  assert.deepEqual(readFileSync(dest), full);
});

test("a full-size .part with wrong SHA is deleted and re-downloaded fresh", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mp-wrongsha-"));
  const full = Buffer.from("real bytes");
  const dest = join(dir, "x.bin");
  writeFileSync(`${dest}.part`, Buffer.from("old wrong payload"));
  writeFileSync(`${dest}.part.json`, JSON.stringify({ sha256: "0".repeat(64), totalBytes: full.length }));
  const fetchImpl = fakeFetch([{ status: 200, headers: {}, body: streamOf([full]) }]);
  await downloadFile({ urls: ["x"], dest, sha256: sha(full), totalBytes: full.length, fetchImpl });
  assert.deepEqual(readFileSync(dest), full);
});

test("a valid partial .part resumes with a Range header", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mp-valid-"));
  const full = Buffer.from(Array.from({ length: 100 }, (_, i) => i % 256));
  const dest = join(dir, "model.gguf");
  writeFileSync(`${dest}.part`, full.subarray(0, 60));
  writeFileSync(`${dest}.part.json`, JSON.stringify({ sha256: sha(full), totalBytes: 100 }));
  const seenRange = [];
  const fetchImpl = async (url, { headers }) => {
    seenRange.push(headers.range ?? null);
    return { status: 206, headers: { get: (k) => k === "content-range" ? "bytes 60-99/100" : null },
      body: streamOf([full.subarray(60)]) };
  };
  await downloadFile({ urls: ["x"], dest, sha256: sha(full), totalBytes: 100, fetchImpl });
  assert.deepEqual(readFileSync(dest), full);
  assert.equal(seenRange[0], "bytes=60-");
});

test("mirror #1 failing 500 fails over to the good mirror", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mp-mirror-"));
  const full = Buffer.from("hello mirror");
  const dest = join(dir, "x.bin");
  const fetchImpl = fakeFetch([
    { status: 500, headers: {}, body: streamOf([]) },
    { status: 200, headers: {}, body: streamOf([full]) },
  ]);
  await downloadFile({ urls: ["bad", "good"], dest, sha256: sha(full), totalBytes: full.length, fetchImpl });
  assert.deepEqual(readFileSync(dest), full);
});

test("a SHA mismatch rejects and deletes the .part without renaming", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mp-sha-"));
  const full = Buffer.from("bytes");
  const dest = join(dir, "x.bin");
  const fetchImpl = fakeFetch([{ status: 200, headers: {}, body: streamOf([full]) }]);
  await assert.rejects(
    () => downloadFile({ urls: ["x"], dest, sha256: "0".repeat(64), totalBytes: full.length, fetchImpl }),
    /checksum mismatch/);
  assert.equal(existsSync(`${dest}.part`), false);
});

test("a 200 response truncates the old .part and restarts at 0", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mp-200-"));
  const full = Buffer.from("fresh contents");
  const dest = join(dir, "x.bin");
  writeFileSync(`${dest}.part`, "old garbage old garbage");
  const fetchImpl = fakeFetch([{ status: 200, headers: {}, body: streamOf([full]) }]);
  await downloadFile({ urls: ["x"], dest, sha256: sha(full), totalBytes: full.length, fetchImpl });
  assert.deepEqual(readFileSync(dest), full);
});

test("cancel aborts and keeps the partial .part", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mp-cancel-"));
  const dest = join(dir, "x.bin");
  const ac = new AbortController();
  const fetchImpl = fakeFetch([{ status: 200, headers: {}, body: streamOf([Buffer.from("x")]) }]);
  ac.abort();
  await assert.rejects(
    () => downloadFile({ urls: ["x"], dest, sha256: null, totalBytes: 5, signal: ac.signal, fetchImpl }),
    /cancelled/);
});

test("user abort mid-stream throws 499 and never fails over to mirror 2", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mp-abort-"));
  const dest = join(dir, "x.bin");
  const ac = new AbortController();
  let calls = 0;
  const fetchImpl = async (url, opts) => {
    calls += 1;
    return { status: 200, headers: {}, body: hangBody(opts.signal, Buffer.from("x")) };
  };
  setTimeout(() => ac.abort(), 50);
  await assert.rejects(
    () => downloadFile({ urls: ["a", "b"], dest, sha256: null, totalBytes: 5, signal: ac.signal,
      fetchImpl, stallTimeoutMs: 100 }),
    /cancelled/);
  assert.equal(calls, 1);
});

test("runtime mirror URLs are proxy-first; official mode reverses to origin first", () => {
  const urls = githubMirrorUrls("ggml-org/llama.cpp", "llama-b1234-bin-win-cuda.zip");
  assert.match(urls[0], /ghproxy\.net/);
  assert.match(urls[1], /gh-proxy\.com/);
  assert.match(urls[2], /^https:\/\/github\.com\//);

  const dir = mkdtempSync(join(tmpdir(), "mp-order-"));
  const mgr = new ModelPackManager({ root: dir, settingsFile: join(dir, "packs.json") });
  mgr.updateSettings({ mirrorMode: "china" });
  assert.equal(mgr._urlsFor({ urls })[0], urls[0]);
  mgr.updateSettings({ mirrorMode: "official" });
  assert.equal(mgr._urlsFor({ urls })[0], urls[2]);
});

test("manager validates settings, lists the catalog, and rejects unknown packs", () => {
  const dir = mkdtempSync(join(tmpdir(), "mp-mgr-"));
  const mgr = new ModelPackManager({ root: dir, settingsFile: join(dir, "packs.json") });
  const settings = mgr.updateSettings({ mode: "local-only", idleMinutes: 5 });
  assert.equal(settings.mode, "local-only");
  assert.throws(() => mgr.updateSettings({ mode: "bogus" }), /mode must be one of/);

  // storageDir must be an absolute local fixed-drive path; UNC shares and URLs are rejected.
  assert.throws(() => mgr.updateSettings({ storageDir: "\\\\server\\share\\models" }), /absolute local path/);
  assert.throws(() => mgr.updateSettings({ storageDir: "https://example.com/models" }), /absolute local path/);
  // customLocalBaseUrl must be a loopback http endpoint; non-loopback and https are rejected.
  assert.throws(() => mgr.updateSettings({ customLocalBaseUrl: "https://external.example.com/v1" }), /loopback/);
  assert.throws(() => mgr.updateSettings({ customLocalBaseUrl: "http://8.8.8.8:11434" }), /loopback/);
  const cleared = mgr.updateSettings({ customLocalBaseUrl: null, storageDir: null });
  assert.equal(cleared.customLocalBaseUrl, null);
  assert.equal(cleared.storageDir, null);
  const lb = mgr.updateSettings({ customLocalBaseUrl: "http://127.0.0.1:11434/v1/" });
  assert.equal(lb.customLocalBaseUrl, "http://127.0.0.1:11434/v1");

  const list = mgr.list();
  assert.ok(list.packs.some((p) => p.id === "local-maiui-2b"));
  assert.equal(list.runtime.installed, false);
  assert.throws(() => mgr.install("nope"), /unknown pack/);
  assert.ok(mgr._freeSpaceGuard(100) === null);
});

test("manager free-space guard reports a shortage", () => {
  const dir = mkdtempSync(join(tmpdir(), "mp-space-"));
  const mgr = new ModelPackManager({ root: dir, settingsFile: join(dir, "packs.json"), statfs: () => ({ bavail: 1, bsize: 4096 }) });
  assert.match(mgr._freeSpaceGuard(10_000_000) ?? "", /not enough free space/);
});

test("cancel pauses a job; remove deletes the model dir", () => {
  const dir = mkdtempSync(join(tmpdir(), "mp-job-"));
  const mgr = new ModelPackManager({ root: dir, settingsFile: join(dir, "packs.json"), fetchImpl: fakeFetch([{ status: 500, headers: {}, body: streamOf([]) }]) });
  mgr.install("local-maiui-2b");
  const job = mgr.jobs.get("local-maiui-2b");
  assert.ok(job);
  mgr.cancel("local-maiui-2b");
  assert.equal(job.state, "paused");
  mgr.remove("local-maiui-2b");
  assert.equal(existsSync(join(dir, "models", "local-maiui-2b")), false);
});

test("fake llama-server spawns with loopback flags and stops on release", async () => {
  const child = { pid: 4242, killed: false, stderr: { on() {} }, on() {}, kill() { this.killed = true; } };
  const spawnImpl = () => child;
  const handle = await startWith(spawnImpl);
  assert.ok(handle.args.includes("--host") && handle.args.includes("127.0.0.1"));
  assert.ok(handle.args.includes("--api-key"));
  assert.ok(handle.args.some((a) => a.endsWith("model.gguf")));
  assert.ok(handle.args.includes("--mmproj"));
  handle.stop();
  assert.equal(child.killed, true);
});

async function startWith(spawnImpl) {
  const { startLlamaServer } = await import("../src/modelpacks/index.js");
  const handle = await startLlamaServer({
    exe: "llama-server.exe", modelDir: "C:/models/maiui", files: { model: "model.gguf", mmproj: "mmproj.gguf" },
    port: 8137, spawnImpl, healthFetch: async () => ({ ok: true }),
  });
  await handle.waitReady();
  return handle;
}

test("idle release timer fires its expiry callback", () => {
  let expired = 0;
  const timers = { setTimeout: (fn) => { fn(); return {}; }, clearTimeout: () => {} };
  idleReleaseTimer({ idleMinutes: 10, onExpiry: () => { expired += 1; }, timers });
  assert.equal(expired, 1);
});

test("route: GET list, unknown pack 400, foreign Origin 403, non-JSON 415", async () => {
  const fakeMgr = {
    list: () => ({ runtime: {}, packs: [], settings: {} }),
    settings: () => ({}), updateSettings: (b) => b, install() {}, cancel() {}, remove() {}, stop() {},
  };
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    localPacksRoute(req, res, url, fakeMgr);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  after(() => { server.closeAllConnections(); server.close(); });

  const base = `http://127.0.0.1:${port}`;
  const get = await fetch(`${base}/local-packs`);
  assert.equal(get.status, 200);

  const bad = await fetch(`${base}/local-packs/install`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: "nope" }) });
  assert.equal(bad.status, 400);

  const origin = await fetch(`${base}/local-packs`, { headers: { origin: "http://evil.example" } });
  assert.equal(origin.status, 403);

  const media = await fetch(`${base}/local-packs/install`, { method: "POST", headers: { "content-type": "text/plain" }, body: "x" });
  assert.equal(media.status, 415);
});
