// Model-pack manager: catalog state, resumable install/cancel/remove jobs, persisted settings, the
// local model-pack card list, and the shared llama-server lifecycle with idle VRAM release.
//
// Storage layout under the root (default `%LOCALAPPDATA%\codeSkydive\modelpacks`, override by
// settings `storageDir`):
//   models/<id>/{model.gguf, mmproj.gguf, chat_template.jinja, manifest.json, NOTICE.txt}
//   runtime/llama/<tag>/...          llama.cpp archives extracted here
//   packs.json                       persisted settings
//
// Everything external (download transport, spawn, GPU probe, filesystem stat) is injected so tests
// run offline against a port-0 fake server and a fake child. The manager never calls a cloud API.
import { existsSync, mkdirSync, readFileSync, rmSync, readdirSync, statfsSync } from "node:fs";
import { dirname, join } from "node:path";
import { platform } from "../platform/index.js";
import { catalogEntry, catalogEntries, packTotalBytes, MAIUI_PACK, RUNTIME_PACK } from "./catalog.js";
import { downloadFile } from "./download.js";
import { writeFileAtomic } from "../atomic-file.js";
import { startLlamaServer, idleReleaseTimer, precheckVram } from "./llama-server.js";
import { SettingsError, validatedSettings } from "./settings.js";
import { orderUrls, probeUrls } from "./speed-probe.js";
import { packCard, runtimeCard, readRuntimeManifest } from "./list-state.js";
export { SettingsError, validatedSettings } from "./settings.js";

export const DEFAULT_SETTINGS = {
  storageDir: null,
  mirrorMode: "auto", // auto | official | china
  idleMinutes: 10, // 0 = never release
  mode: "dcc-hybrid", // dcc-hybrid | cloud-plan-local-perceive | local-only
  enableLocalGrounding: true,
  enableLocalMonitor: true,
  replayCacheEnabled: false,
  customLocalBaseUrl: null,
  customLocalApiKey: null,
};

const ROOT_ENV = process.env.LOCALAPPDATA;
const defaultRoot = () => ROOT_ENV
  ? join(ROOT_ENV, "codeSkydive", "modelpacks")
  : join(process.cwd(), "modelpacks");

export class ModelPackManager {
  constructor({ root, settingsFile, fetchImpl, spawnImpl, execImpl, netImpl, log = () => {},
    timers, statfs, clock = Date.now, extractImpl } = {}) {
    this.customRoot = root;
    this.settingsFile = settingsFile || process.env.CODESKYDIVE_PACKS_FILE
      || join(platform.stateDir(), "modelpacks", "packs.json");
    this.fetchImpl = fetchImpl;
    this.spawnImpl = spawnImpl;
    this.execImpl = execImpl;
    this.netImpl = netImpl;
    this.timers = timers;
    this.clock = clock;
    this.extractImpl = extractImpl;
    this.log = log;
    this.statfs = statfs ?? statfsSync;
    this.jobs = new Map();
    this.runtimeJob = null;
    this.server = null;
    this.idleTimer = null;
    this._settings = this._loadSettings();
  }

  root() { return this._settings.storageDir || this.customRoot || defaultRoot(); }
  modelsDir(id) { return join(this.root(), "models", id); }
  runtimeDir() { return join(this.root(), "runtime", "llama"); }

  settings() { return { ...DEFAULT_SETTINGS, ...this._settings }; }

  updateSettings(patch) {
    const next = { ...this.settings(), ...validatedSettings(patch) };
    this._settings = next;
    if (this.settingsFile) { mkdirSync(dirname(this.settingsFile), { recursive: true }); writeFileAtomic(this.settingsFile, JSON.stringify(next, null, 2)); }
    this._applyIdleMinutes(next.idleMinutes);
    return next;
  }

  _loadSettings() {
    if (!this.settingsFile || !existsSync(this.settingsFile)) return {};
    try { return JSON.parse(readFileSync(this.settingsFile, "utf8")); } catch { return {}; }
  }

  // ---------- catalog state ----------

  entry(id) { return catalogEntry(id); }

  installedModel(id) {
    const dir = this.modelsDir(id);
    const entry = this.entry(id);
    if (!entry?.files) return false;
    return entry.files.every((f) => existsSync(join(dir, f.name)));
  }

  runtimeInstalled() {
    const dir = this.runtimeDir();
    if (!existsSync(dir)) return false;
    return readdirSync(dir).some((tag) => existsSync(join(dir, tag, "llama-server.exe")));
  }

  /** Settings shape for the Settings pane: runtime block, model cards, current settings. */
  list() {
    const packs = catalogEntries().filter((e) => e.id !== RUNTIME_PACK.id)
      .map((e) => packCard(e, { job: this.jobs.get(e.id), installed: this.installedModel(e.id), dir: this.modelsDir(e.id) }));
    const rt = this.jobs.get(RUNTIME_PACK.id);
    const installed = this.runtimeInstalled();
    const manifest = readRuntimeManifest(this.runtimeDir());
    return {
      runtime: runtimeCard({ job: rt, manifest, runtimeDir: this.runtimeDir(), installed }),
      packs, settings: this.settings(),
    };
  }

  // ---------- install / cancel / remove ----------

  install(id) {
    const entry = this.entry(id);
    if (!entry) throw new SettingsError(400, `unknown pack: ${id}`);
    if (this.jobs.get(id)?.state === "downloading") return;
    if (entry.id === RUNTIME_PACK.id) { this._installRuntime(); return; }
    if (this.installedModel(id)) return;

    const job = { state: "downloading", progress: 0, downloadedBytes: 0, totalBytes: packTotalBytes(entry),
      speedBps: 0, etaSec: null, error: null, abort: new AbortController(), startedAt: this.clock() };
    this.jobs.set(id, job);
    this._runModel(entry, job).then(
      () => { if (this.jobs.get(id) === job) this.jobs.delete(id); this.log(`modelpacks: installed ${id}`); },
      (err) => {
        job.state = job.abort.signal.aborted ? "paused" : "error";
        job.error = job.abort.signal.aborted ? null : err.message;
        if (this.jobs.get(id) !== job) return; // superseded by a newer job for the same pack
        this.log(`modelpacks: ${id} failed: ${err.message}`);
      });
  }

  async _runModel(entry, job) {
    const total = packTotalBytes(entry);
    const space = this._freeSpaceGuard(total, RUNTIME_PACK.id === entry.id);
    if (space) throw new SettingsError(400, space);
    const dir = this.modelsDir(entry.id);
    mkdirSync(dir, { recursive: true });

    for (const file of entry.files) {
      const ordered = this._urlsFor(file);
      const urls = this.settings().mirrorMode === "auto"
        ? await probeUrls(ordered, { fetchImpl: this.fetchImpl, timeoutMs: 3000 }).catch(() => ordered)
        : ordered;
      const dest = join(dir, file.name);
      let last = 0;
      await downloadFile({
        urls, dest, sha256: file.sha256, totalBytes: file.size,
        signal: job.abort.signal, validate: file.validate, fetchImpl: this.fetchImpl, log: this.log,
        onProgress: (got, size) => {
          job.downloadedBytes = Math.min(got, total);
          job.progress = Math.min(0.99, (job.downloadedBytes / total));
          job.speedBps = last ? Math.round((got - last) / Math.max(1, (this.clock() - job.startedAt) / 1000)) : 0;
          job.etaSec = size > got ? Math.round((size - got) / Math.max(1, job.speedBps)) : 0;
          last = got;
        },
      });
    }
    writeFileAtomic(join(dir, "manifest.json"), JSON.stringify({
      id: entry.id, installedAt: new Date().toISOString(), files: entry.files.map((f) => ({ name: f.name, size: f.size })),
    }, null, 2));
    writeFileAtomic(join(dir, "NOTICE.txt"), `${entry.name}\n${entry.license}\n${entry.upstreamUrl}\n`);
  }

  _installRuntime() {
    if (this.runtimeInstalled() || this.runtimeJob) return;
    const job = { state: "downloading", progress: 0, error: null, version: null, gpuBackend: null,
      downloadedBytes: 0, totalBytes: 0, speedBps: 0, etaSec: null, abort: new AbortController() };
    this.jobs.set(RUNTIME_PACK.id, job);
    const task = Promise.resolve()
      .then(() => this._runRuntime(job))
      .then(() => { if (this.jobs.get(RUNTIME_PACK.id) === job) this.jobs.delete(RUNTIME_PACK.id); this.log(`modelpacks: runtime ${job.version} installed`); },
        (err) => {
          job.state = job.abort.signal.aborted ? "paused" : "error";
          job.error = job.abort.signal.aborted ? null : err.message;
          if (this.jobs.get(RUNTIME_PACK.id) === job) this.log(`modelpacks: runtime install failed: ${job.error}`);
        })
      .finally(() => { if (this.runtimeJob === task) this.runtimeJob = null; });
    this.runtimeJob = task;
  }

  // Default `extractImpl` resolves GitHub release assets and extracts into `<runtimeDir>/<tag>/`.
  async _runRuntime(job) {
    if (!this.extractImpl) throw new SettingsError(501, "runtime install extractImpl is not configured");
    await this.extractImpl({ job, root: this.runtimeDir(), packsRoot: this.root(), settings: this.settings(),
      fetchImpl: this.fetchImpl, spawnImpl: this.spawnImpl, execImpl: this.execImpl, statfs: this.statfs,
      log: this.log, abort: job.abort.signal });
  }

  cancel(id) {
    const job = this.jobs.get(id);
    if (job) { job.abort.abort(); job.state = "paused"; }
  }

  remove(id, includeRuntime = false) {
    const entry = this.entry(id);
    if (!entry) throw new SettingsError(400, `unknown pack: ${id}`);
    this.cancel(id);
    this.jobs.delete(id);
    if (this.server && id === MAIUI_PACK.id) this._releaseServer("removed");
    if (entry.id === RUNTIME_PACK.id) {
      if (includeRuntime) rmSync(this.runtimeDir(), { recursive: true, force: true });
      return;
    }
    rmSync(this.modelsDir(id), { recursive: true, force: true });
  }

  // ---------- server lifecycle ----------

  /** Lazily start the local model server; returns the handle, or `{warming:true,retryAfterMs}` while starting. */
  async ensureServer() {
    if (this.server && this.server.state === "ready") { this.idleTimer?.touch(); return this.server; }
    if (this.server?.state === "starting") return { warming: true, retryAfterMs: 1500 };
    if (!this.installedModel(MAIUI_PACK.id)) throw new SettingsError(409, "local model is not installed");

    const probe = precheckVram({ neededMiB: MAIUI_PACK.vramEstimateMiB, execImpl: this.execImpl, log: this.log });
    if (!probe.ok) throw new SettingsError(409, probe.reason);

    const dir = this.modelsDir(MAIUI_PACK.id);
    const files = { model: "model.gguf", mmproj: "mmproj.gguf", template: "chat_template.jinja" };
    let manifestNgl = 99;
    const exe = this._runtimeExe();
    try {
      const manifestFile = join(dirname(exe), "manifest.json");
      if (existsSync(manifestFile)) manifestNgl = Number(JSON.parse(readFileSync(manifestFile, "utf8")).ngl ?? 99);
    } catch { /* default */ }
    const tryStart = async (ngl) => {
      const handle = await startLlamaServer({ exe, modelDir: dir, files, ngl,
        spawnImpl: this.spawnImpl, netImpl: this.netImpl, log: this.log });
      try { await handle.waitReady(); return handle; }
      catch (err) { try { handle.stop(); } catch { /* ignore */ } throw err; }
    };
    try { this.server = await tryStart(manifestNgl); }
    catch (err) {
      this.server = null;
      this.log(`modelpacks: GPU start failed (${err.message}); retrying with CPU (-ngl 0)`);
      this.server = await tryStart(0);
    }
    this._applyIdleMinutes(this.settings().idleMinutes);
    return this.server;
  }

  _runtimeExe() {
    const dir = this.runtimeDir();
    if (!existsSync(dir)) return "llama-server.exe";
    const tag = readdirSync(dir).find((t) => existsSync(join(dir, t, "llama-server.exe")));
    return tag ? join(dir, tag, "llama-server.exe") : "llama-server.exe";
  }

  _applyIdleMinutes(idleMinutes) {
    this.idleTimer?.clear();
    if (!this.server) return;
    this.idleTimer = idleReleaseTimer({ idleMinutes, timers: this.timers,
      onExpiry: () => this._releaseServer("stopped (idle)"), clock: this.clock });
  }

  _releaseServer(reason) {
    this.idleTimer?.clear();
    this.server?.stop();
    this.server = null;
    this.log(`modelpacks: local model released (${reason})`);
  }

  stop() { this._releaseServer("stopped"); }

  // ---------- helpers ----------

  _urlsFor(file) {
    return orderUrls(file.urls, this.settings().mirrorMode);
  }

  // Free-space check: when the target root does not exist yet, walk up to the nearest existing
  // ancestor so the statfs still reports the right volume. statfs stays injectable for tests.
  _freeSpaceGuard(modelBytes, _runtime) {
    let free = Infinity;
    const target = this.root();
    let dir = target;
    try {
      while (dir && !existsSync(dir)) dir = dirname(dir);
      const s = this.statfs(dir || target);
      free = s.bavail * s.bsize;
    } catch { return null; } // statfs unavailable: do not block
    const required = Math.ceil(modelBytes * 1.15) + 150 * 1024 * 1024; // +150 MB runtime headroom
    if (free < required) {
      return `not enough free space: need ${Math.ceil(required / 1024 / 1024)} MB, free ${Math.ceil(free / 1024 / 1024)} MB`;
    }
    return null;
  }
}
