// Resumable, mirror-failover download for local model packs (contract v2 section 5.3).
//
// A download writes a `<dest>.part` plus a `<dest>.part.json` control file
// (`{sha256, totalBytes, url}`). It is NOT deleted on a stall or a mirror error: the next mirror
// resumes from the bytes already kept. The `.part` is deleted only on cancel-by-removal, on a checksum
// mismatch, or after the completed file is renamed into place.
//
// Resume rules:
//   * A stored `.part` is resumed only when its recorded SHA matches the expected one and its length is
//     below the total. A corrupt, oversized or complete-but-mismatched part is discarded and the
//     download starts from byte 0. Artifacts without a pinned SHA (the template text) always fetch
//     fresh.
//   * A resume request sends `Range: bytes=<existing>-`. HTTP 206 with a `Content-Range` start equal
//     to `existing` appends; HTTP 200 truncates the `.part` and restarts at 0.
//
// Per-source stalls, trickle rates and header timeouts abort that source and fail over to the next
// mirror; the user's own cancel signal aborts everything. The HTTP transport is injected (`fetchImpl`).
import { createHash } from "node:crypto";
import {
  createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, statSync,
  writeFileSync, renameSync, rmSync,
} from "node:fs";
import { dirname } from "node:path";

export class DownloadError extends Error {
  constructor(status, message) { super(message); this.name = "DownloadError"; this.status = status; }
}

const readMeta = (file) => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; } };
const mkdir = (dir) => { if (dir) mkdirSync(dir, { recursive: true }); };

function hashFilePrefix(path, hash, length) {
  return new Promise((resolve, reject) => {
    const stream = createReadStream(path, { start: 0, end: Math.max(0, length - 1) });
    stream.on("data", (c) => hash.update(c));
    stream.on("error", reject);
    stream.on("end", resolve);
  });
}

/**
 * Downloads one pinned file from the first source that delivers it.
 *
 * @param {object} o
 * @param {string[]} o.urls            origin then mirrors, tried in order.
 * @param {string} o.dest               final file path (written only after the hash passes).
 * @param {string|null} [o.sha256]     expected hex SHA-256; null skips the check (template text).
 * @param {number} o.totalBytes         pinned expected size.
 * @param {AbortSignal} [o.signal]
 * @param {(received:number,total:number)=>void} [o.onProgress]
 * @param {(url:string,err:Error)=>void} [o.onMirrorFail]
 * @param {typeof fetch} [o.fetchImpl]  injected HTTP transport (defaults to global fetch).
 * @param {number} [o.connectTimeoutMs=15000]   headers/connect deadline.
 * @param {number} [o.stallTimeoutMs=60000]    no-bytes deadline between chunks.
 * @param {number} [o.tooSlowGraceMs=15000]      after this, ETA may trigger a switch.
 * @param {number} [o.tooSlowMaxEtaMs=120000]    ETA above this (with another source left) switches.
 * @param {{minKb?:number,maxKb?:number,mustContain?:string[]}} [o.validate]
 */
export async function downloadFile({ urls, dest, sha256 = null, totalBytes, signal, onProgress = () => {},
  onMirrorFail = () => {}, fetchImpl = globalThis.fetch, validate = null, log = () => {},
  connectTimeoutMs = 15000, stallTimeoutMs = 60000, tooSlowGraceMs = 15000, tooSlowMaxEtaMs = 120000 }) {
  mkdir(dirname(dest));
  const part = `${dest}.part`;
  const meta = `${dest}.part.json`;
  const want = sha256?.toLowerCase();
  const errors = [];

  // Artifacts without a pinned checksum always fetch fresh; a corrupt/old part must not be resumed.
  if (!want) rmSync(part, { force: true });

  const stored = existsSync(part) ? statSync(part).size : 0;
  if (stored > 0) {
    const storedMeta = readMeta(meta);
    const resumable = stored < totalBytes && (!want || storedMeta?.sha256 === want);
    if (stored >= totalBytes) {
      if (want && !(await matchesSha(part, want))) rmSync(part, { force: true });
      else if (want) { renameSync(part, dest); rmSync(meta, { force: true }); return { bytes: stored, resumed: true, url: null }; }
    } else if (!resumable) {
      rmSync(part, { force: true }); // corrupt or oversized: restart from 0
    }
  }

  for (const url of urls) {
    if (signal?.aborted) throw new DownloadError(499, "cancelled");
    try {
      return await trySource(url, { part, meta, dest, want, totalBytes, signal, onProgress,
        fetchImpl, validate, log, connectTimeoutMs, stallTimeoutMs, tooSlowGraceMs, tooSlowMaxEtaMs,
        more: urls.indexOf(url) < urls.length - 1 });
    } catch (e) {
      if (signal?.aborted || e?.status === 499) throw new DownloadError(499, "cancelled");
      errors.push(`${host(url)}: ${e.message}`);
      onMirrorFail(url, e);
      log(`download: ${host(url)} failed: ${e.message}`);
    }
  }
  throw new DownloadError(502, errors.join("; ") || "all sources failed");
}

async function trySource(url, ctx) {
  const { part, meta, dest, want, totalBytes, signal, onProgress, fetchImpl, validate, log,
    connectTimeoutMs, stallTimeoutMs, tooSlowGraceMs, tooSlowMaxEtaMs, more } = ctx;

  let existing = existsSync(part) ? statSync(part).size : 0;
  const storedMeta = readMeta(meta);
  const resumable = existing > 0 && existing < totalBytes && (!want || storedMeta?.sha256 === want);

  const stallCtrl = new AbortController();
  const combined = AbortSignal.any([...(signal ? [signal] : []), stallCtrl.signal]);
  let out = null;

  try {
    const headers = { range: resumable ? `bytes=${existing}-` : undefined };
    const res = await raceTimeout(
      fetchImpl(url, { headers, signal: combined, redirect: "follow" }),
      connectTimeoutMs, "connect timeout");
    const status = res.status ?? 0;
    const ok = res.ok ?? (status >= 200 && status < 300);
    if (!ok || !res.body) throw new DownloadError(status || 502, `HTTP ${status || "?"}`);

    let mode = "append";
    if (res.status === 206) {
      const range = header(res, "content-range") || "";
      const start = Number(/bytes\s+(\d+)-/.exec(range)?.[1]);
      if (!Number.isFinite(start) || start !== existing) {
        throw new DownloadError(502, `Content-Range start ${start} does not match resume offset ${existing}`);
      }
    } else {
      mode = "truncate"; existing = 0; // 200: source ignored Range; restart at 0.
    }

    const hash = createHash("sha256");
    if (existing > 0) await hashFilePrefix(part, hash, existing);

    out = createWriteStream(part, { flags: mode === "append" ? "a" : "w" });
    const started = Date.now();
    let received = existing;
    let bytesAtGrace = existing;

    for await (const chunk of readBody(res.body, stallTimeoutMs)) {
      if (signal?.aborted) throw new DownloadError(499, "cancelled");
      hash.update(chunk);
      received += chunk.length;
      if (!out.write(chunk)) await new Promise((r) => out.once("drain", r));
      onProgress(received, totalBytes);

      // TooSlow: after the grace window, an ETA over the ceiling with another source left switches.
      const elapsed = Date.now() - started;
      if (more && elapsed > tooSlowGraceMs) {
        const rate = Math.max(1, (received - bytesAtGrace) / Math.max(1, (elapsed - tooSlowGraceMs) / 1000));
        const etaMs = ((totalBytes - received) / rate) * 1000;
        if (etaMs > tooSlowMaxEtaMs) {
          throw new DownloadError(504, `too slow (ETA ${Math.round(etaMs / 1000)}s)`);
        }
      }
    }
    await new Promise((resolve, reject) => out.end((e) => (e ? reject(e) : resolve())));
    if (signal?.aborted) throw new DownloadError(499, "cancelled");

    const digest = hash.digest("hex");
    if (want && digest !== want) {
      rmSync(part, { force: true }); rmSync(meta, { force: true });
      throw new DownloadError(400, `checksum mismatch: expected ${want}, got ${digest}`);
    }
    if (validate) validateText(part, validate);
    renameSync(part, dest);
    rmSync(meta, { force: true });
    log(`download: ${dest} complete (${received} bytes)`);
    return { bytes: received, resumed: existing > 0, url };
  } catch (e) {
    try { out?.destroy(); } catch { /* ignore */ }
    // Keep the `.part` for the next mirror; record the offset so resume can continue.
    writeMeta(meta, want, totalBytes, url);
    throw e;
  } finally {
    try { stallCtrl.abort(); } catch { /* already aborted */ }
  }
}

function validateText(file, { minKb = 0, maxKb = Infinity, mustContain = [] }) {
  const text = readFileSync(file, "utf8");
  const kb = text.length / 1024;
  if (kb < minKb || kb > maxKb) throw new DownloadError(400, `template size ${kb.toFixed(1)} KB outside ${minKb}–${maxKb} KB`);
  for (const needle of mustContain) {
    if (!text.includes(needle)) throw new DownloadError(400, `template missing required marker ${needle}`);
  }
}

async function matchesSha(path, want) {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(path);
    stream.on("data", (c) => hash.update(c));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex") === want));
  });
}

function writeMeta(meta, sha256, totalBytes, url) {
  mkdir(dirname(meta));
  writeFileSync(meta, JSON.stringify({ sha256, totalBytes, url }), "utf8");
}

const host = (url) => { try { return new URL(url).host; } catch { return url; } };

/** Read a header from a real fetch Response or a plain test object (case-insensitive). */
function header(res, name) {
  const h = res.headers;
  if (!h) return null;
  if (typeof h.get === "function") return h.get(name);
  return h[name] ?? h[name.toLowerCase()] ?? null;
}

/** Race a promise against a timeout. The timer must stay ref'd while racing (otherwise Node exits
 *  early when the only pending work is this timer and an unhandled-less stalled body promise), and
 *  is always cleared on settle so it never keeps the process alive after completion. */
function raceTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, rej) => {
    timer = setTimeout(() => rej(new DownloadError(504, label)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** Drain an async-iterable body one chunk at a time, racing each read against the stall deadline. */
async function* readBody(body, stallTimeoutMs, onChunk) {
  const reader = typeof body?.getReader === "function" ? body.getReader() : null;
  const it = reader ? null : body?.[Symbol.asyncIterator]?.();
  try {
    while (true) {
      const next = reader
        ? await raceTimeout(reader.read(), stallTimeoutMs, "stalled")
        : await raceTimeout(it.next(), stallTimeoutMs, "stalled");
      if (next.done) break;
      yield next.value;
      onChunk?.(next.value);
    }
  } finally {
    // Fire-and-forget: a generator suspended at an internal await cannot process .return() promptly.
    if (reader) void reader.cancel?.().catch(() => {});
    else void it?.return?.().catch?.(() => {});
  }
}

/** Convenience used by tests: report the bytes a kept `.part` still holds. */
export function partBytes(part) { return existsSync(part) ? statSync(part).size : 0; }
