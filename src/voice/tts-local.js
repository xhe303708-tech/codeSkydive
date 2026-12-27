// Local neural TTS: one persistent worker child (tts-worker.js) running the sherpa-onnx OfflineTts, with
// crash restart and a hard per-synthesis timeout. The parent encodes the PCM16 mono WAV itself so the
// worker stays a thin native bridge. Pure helpers encodeWavPcm16/isNonSilentSamples are exported for tests
// (Lane 10) and the cloud/system fallback paths.
import { spawn } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { listModels, install as catalogInstall, cancel as catalogCancel, remove as catalogRemove } from "./tts-catalog.js";
import { voiceDirFor } from "./tts-config.js";

const REAL_WORKER = fileURLToPath(new URL("./tts-worker.js", import.meta.url));
const SYNTH_TIMEOUT_MS = 30_000;
const IDLE_MS = 5 * 60_000;
const MAX_RESTARTS = 3;

/**
 * Encodes Float32 samples in [-1, 1] into a 16-bit PCM mono WAV (44-byte RIFF/WAVE header).
 * @param {Float32Array|number[]} samples
 * @param {number} sampleRate
 */
export function encodeWavPcm16(samples, sampleRate) {
  const n = samples.length;
  const dataLen = n * 2;
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + dataLen, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16); // PCM chunk size
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28); // byte rate
  header.writeUInt16LE(2, 32); // block align
  header.writeUInt16LE(16, 34); // bits per sample
  header.write("data", 36);
  header.writeUInt32LE(dataLen, 40);
  const pcm = Buffer.alloc(dataLen);
  for (let i = 0; i < n; i++) {
    const v = Math.max(-1, Math.min(1, Number(samples[i]) || 0));
    pcm.writeInt16LE(Math.round(v * 0x7fff), i * 2);
  }
  return Buffer.concat([header, pcm]);
}

/**
 * Whether the samples carry audible speech: peak above 0.01 and (when a sample rate is given) at least
 * 0.15 s long. Accepts a Float32Array or a plain number array.
 * @param {Float32Array|number[]} samples
 * @param {number} [sampleRate]
 */
export function isNonSilentSamples(samples, sampleRate) {
  if (!samples || samples.length === 0) return false;
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const a = Math.abs(Number(samples[i]) || 0);
    if (a > peak) peak = a;
  }
  if (peak <= 0.01) return false;
  if (Number.isFinite(sampleRate) && sampleRate > 0 && samples.length / sampleRate < 0.15) return false;
  return true;
}

let child = null;
let restarts = 0;
let idleTimer = null;
const pending = new Map(); // id -> { resolve, reject, timer, pcmPath }
let nextId = 0;

function workerEnv(voiceDir) {
  return { env: { ...process.env, CODESKYDIVE_VOICE_DIR: voiceDir }, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] };
}

/** Best-effort removal of a predicted or received PCM temp file; missing files are ignored. */
function removePcm(pcmPath) {
  if (!pcmPath) return;
  try { rmSync(pcmPath, { force: true }); } catch { /* already gone */ }
}

function rejectPending(err) {
  for (const p of pending.values()) { clearTimeout(p.timer); removePcm(p.pcmPath); p.reject(err); }
  pending.clear();
}

function ensureWorker(voiceDir) {
  if (child && !child.killed) return child;
  const env = workerEnv(voiceDir);
  // Resolve the bridge script per spawn; env override is read fresh for the failure-path unit test.
  const workerScript = process.env.CODESKYDIVE_TTS_WORKER || REAL_WORKER;
  child = spawn(process.execPath, [workerScript, voiceDir], { ...env, env: env.env });
  restarts += 1;
  child.stdout.setEncoding("utf8");
  let buffer = "";
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let nl;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      const p = pending.get(msg.id);
      if (!p) continue;
      pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.ok) p.resolve(msg);
      else { removePcm(p.pcmPath); p.reject(new Error(msg.error || "local TTS failed")); }
    }
  });
  child.on("exit", () => {
    rejectPending(new Error("TTS worker exited"));
    child = null;
  });
  // Never let the native child outlive the service; unref so it does not hold the event loop open.
  child.unref();
  return child;
}

function touchIdle() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => stopWorker(), IDLE_MS);
  idleTimer.unref?.();
}

function stopWorker() {
  clearTimeout(idleTimer);
  rejectPending(new Error("TTS worker stopped"));
  if (child) { child.removeAllListeners("exit"); child.kill(); child = null; }
  restarts = 0;
}

// Kill the worker when the service exits so no native child leaks after shutdown.
process.on("exit", () => { if (child) child.kill(); });

/** Housekeeping: drop the idle worker after the clear-cache request. */
export function clearLocalCache() { stopWorker(); }

/**
 * Synthesizes speech with the installed local model. Returns the WAV buffer and its sample rate.
 * @param {string} text
 * @param {{ modelId?: string, speed?: number, rate?: number, voiceDir?: string, stateDir?: string, sid?: number }} [opts]
 */
export function synthesizeLocal(text, opts = {}) {
  const models = listModels(opts);
  const model = models.find((m) => m.id === opts.modelId) ?? models.find((m) => m.installed);
  if (!model || !model.installed) throw new Error("local TTS model not downloaded");
  const voiceDir = voiceDirFor(opts);
  ensureWorker(voiceDir);

  return new Promise((resolve, reject) => {
    const id = `tts-${Date.now()}-${nextId++}`;
    // Predict the worker's temp PCM path so it can be removed if the run times out or the worker dies
    // before replying; the success reply carries the same path and removes it in `done`.
    const pcmPath = join(tmpdir(), `osd-tts-${child.pid}-${id}.f32`);
    const timer = setTimeout(() => {
      pending.delete(id);
      removePcm(pcmPath);
      stopWorker();
      reject(new Error("local TTS timed out"));
    }, SYNTH_TIMEOUT_MS);
    const done = (msg) => {
      try {
        const pcm = readFileSync(msg.pcmPath);
        const bytes = pcm.byteLength - (pcm.byteLength % 4);
        const aligned = pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + bytes);
        const samples = new Float32Array(aligned);
        if (!isNonSilentSamples(samples, msg.sampleRate)) throw new Error("local TTS produced silence");
        restarts = 0;
        resolve({ wav: encodeWavPcm16(samples, msg.sampleRate), sampleRate: msg.sampleRate });
      } catch (e) {
        reject(e instanceof Error ? e : new Error(String(e)));
      } finally {
        removePcm(msg.pcmPath);
      }
    };
    pending.set(id, { resolve: done, reject, timer, pcmPath });
    const speed = Number.isFinite(Number(opts.speed)) ? Number(opts.speed) : Number(opts.rate) || 1.0;
    child.stdin.write(JSON.stringify({ id, modelDir: model.path, text, speed, sid: opts.sid ?? 0 }) + "\n");
    touchIdle();
  });
}

/**
 * Loads the installed local TTS model and runtime into the persistent worker without synthesizing audio.
 * Voice mode calls this when it starts so the first reply does not pay the model load time.
 */
export function prewarmLocalTts(opts = {}) {
  const models = listModels(opts);
  const model = models.find((m) => m.id === opts.modelId) ?? models.find((m) => m.installed);
  if (!model || !model.installed) return Promise.resolve(false);
  const voiceDir = voiceDirFor(opts);
  ensureWorker(voiceDir);
  return new Promise((resolve, reject) => {
    const id = `tts-warm-${Date.now()}-${nextId++}`;
    const timer = setTimeout(() => {
      pending.delete(id);
      stopWorker();
      reject(new Error("local TTS warm-up timed out"));
    }, SYNTH_TIMEOUT_MS);
    pending.set(id, { resolve: () => resolve(true), reject, timer, pcmPath: null });
    child.stdin.write(JSON.stringify({ id, warm: true, modelDir: model.path }) + "\n");
    touchIdle();
  });
}

// Catalog delegation: Settings lists, downloads, cancels and removes the local model cards.
export const listLocalModels = (opts = {}) => listModels(opts);
export const installLocalModel = (id, opts = {}) => catalogInstall(id, opts);
export const cancelLocalModel = (id) => catalogCancel(id);
export const removeLocalModel = (id, opts = {}) => catalogRemove(id, opts);
