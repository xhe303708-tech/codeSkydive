// llama.cpp Windows runtime release resolution and installation (contract v2 §4).
// Resolves the newest numeric build tag (`bNNNN`, which GitHub marks `prerelease:true`) from the
// GitHub Releases API — never `/releases/latest` — caches it 24 h, verifies every asset's SHA-256
// digest from release metadata, picks CUDA 13.x (NVIDIA driver >= 580) or Vulkan, extracts with
// system `tar.exe`, smoke-runs `llama-server.exe --version`, and only then writes `manifest.json`.

import { execFile as nodeExecFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, cpSync, statfsSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { downloadFile } from "./download.js";
import { GH_MIRRORS } from "./catalog.js";
import { orderUrls, probeUrls } from "./speed-probe.js";
import { writeFileAtomic } from "../atomic-file.js";

const execFileP = promisify(nodeExecFile);
const DEFAULT_API = "https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=8";
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const NOTICE = [
  "llama.cpp runtime (MIT License)",
  "Upstream: https://github.com/ggml-org/llama.cpp",
  "Copyright (c) 2023-2026 The ggml authors",
  "CUDA runtime libraries (when included) are subject to the NVIDIA CUDA Toolkit EULA.",
  "",
].join("\n");

function assetSha(asset) {
  const m = /^sha256:([0-9a-f]{64})$/i.exec(String(asset?.digest ?? ""));
  return m ? m[1].toLowerCase() : null;
}

function normalizeRelease(raw) {
  if (!raw || !/^b\d+$/.test(raw.tag_name || "")) throw new Error("llama.cpp API returned no numeric build tag");
  const assets = (Array.isArray(raw.assets) ? raw.assets : [])
    .map((a) => ({ name: String(a.name || ""), size: Number(a.size) || 0, sha256: assetSha(a), url: String(a.browser_download_url || "") }))
    .filter((a) => a.name && a.sha256);
  if (!assets.length) throw new Error(`llama.cpp ${raw.tag_name} assets have no SHA-256 digests`);
  return { tag: raw.tag_name, assets };
}

function readCache(file) {
  try {
    const c = JSON.parse(readFileSync(file, "utf8"));
    return c && /^b\d+$/.test(c.tag) && Array.isArray(c.assets) && c.assets.length ? c : null;
  } catch { return null; }
}

/** Resolve latest numeric llama.cpp build, with 24 h cache and stale-cache offline fallback. */
export async function resolveLlamaRelease({ cacheFile, fetchImpl = globalThis.fetch, now = Date.now,
  signal, ttlMs = CACHE_TTL_MS, apiUrl = DEFAULT_API } = {}) {
  const cached = cacheFile ? readCache(cacheFile) : null;
  if (cached && now() - (cached.resolvedAt || 0) < ttlMs) return { ...cached, fromCache: true };
  try {
    const timeout = AbortSignal.timeout(20_000);
    const sig = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const res = await fetchImpl(apiUrl, {
      signal: sig,
      headers: { accept: "application/vnd.github+json", "user-agent": "codeSkydive-modelpacks" },
    });
    if (!res.ok) throw new Error(`GitHub releases HTTP ${res.status}`);
    const list = await res.json();
    const raw = (Array.isArray(list) ? list : []).find((r) => /^b\d+$/.test(r?.tag_name || ""));
    const rel = normalizeRelease(raw);
    const record = { ...rel, resolvedAt: now() };
    if (cacheFile) { mkdirSync(dirname(cacheFile), { recursive: true }); writeFileAtomic(cacheFile, JSON.stringify(record, null, 2)); }
    return { ...record, fromCache: false };
  } catch (err) {
    if (signal?.aborted) throw err;
    if (cached) return { ...cached, fromCache: true, stale: true };
    throw new Error(`cannot resolve llama.cpp release: ${err.message}`);
  }
}

export function parseDriverMajor(text) {
  const m = /(\d{3})\.\d+/.exec(String(text ?? ""));
  return m ? Number(m[1]) : 0;
}

export async function detectNvidiaDriverMajor(execImpl) {
  if (execImpl) {
    try { return parseDriverMajor(await execImpl("nvidia-smi", ["--query-gpu=driver_version", "--format=csv,noheader"])); } catch { return 0; }
  }
  try {
    const { stdout } = await execFileP("nvidia-smi", ["--query-gpu=driver_version", "--format=csv,noheader"],
      { timeout: 5000, windowsHide: true });
    return parseDriverMajor(stdout);
  } catch { return 0; }
}

/** Ordered install plans: CUDA 13.x (driver >= 580, llama zip + cudart zip) then Vulkan then CPU. */
export function pickBackendPlans(tag, assets, driverMajor) {
  const byName = new Map(assets.map((a) => [a.name, a]));
  const plans = [];
  if (driverMajor >= 580) {
    for (const cuda of assets) {
      const m = /^llama-b\d+-bin-win-cuda-(13\.\d+)-x64\.zip$/.exec(cuda.name);
      if (!m) continue;
      const cudart = byName.get(`cudart-llama-bin-win-cuda-${m[1]}-x64.zip`);
      if (cudart) plans.push({ gpuBackend: "cuda13", ngl: 99, files: [cuda, cudart] });
    }
  }
  const vulkan = assets.find((a) => /^llama-b\d+-bin-win-vulkan-x64\.zip$/.test(a.name));
  if (vulkan) plans.push({ gpuBackend: "vulkan", ngl: 99, files: [vulkan] });
  const cpu = assets.find((a) => /^llama-b\d+-bin-win-cpu-x64\.zip$/.test(a.name));
  if (cpu) plans.push({ gpuBackend: "cpu", ngl: 0, files: [cpu] });
  if (!plans.length) throw new Error(`release ${tag} has no supported Windows x64 runtime assets`);
  return plans;
}

export function runtimeAssetUrls(tag, asset, mirrorMode = "auto", repo = "ggml-org/llama.cpp") {
  const origin = asset.url || `https://github.com/${repo}/releases/download/${tag}/${asset.name}`;
  const mirrors = GH_MIRRORS.map((m) => `${m}${origin}`);
  return orderUrls([origin, ...mirrors], mirrorMode);
}

function findFileRecursive(dir, target, depth = 0) {
  if (depth > 6 || !existsSync(dir)) return null;
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, ent.name);
    if (ent.isFile() && ent.name.toLowerCase() === target) return full;
    if (ent.isDirectory()) {
      const hit = findFileRecursive(full, target, depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

function moveDirContents(srcDir, destDir) {
  mkdirSync(destDir, { recursive: true });
  for (const name of readdirSync(srcDir)) {
    const from = join(srcDir, name);
    const to = join(destDir, name);
    try { renameSync(from, to); } catch { cpSync(from, to, { recursive: true }); rmSync(from, { recursive: true, force: true }); }
  }
}

// CUDA ships as two archives; cudart DLLs can land in staging root or a sibling folder outside the
// llama-server.exe directory. Move any remaining DLLs into destDir so they are never deleted with staging.
function moveRemainingDlls(dir, destDir) {
  if (!existsSync(dir)) return;
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, ent.name);
    if (ent.isDirectory()) { moveRemainingDlls(full, destDir); continue; }
    if (!ent.name.toLowerCase().endsWith(".dll")) continue;
    const to = join(destDir, ent.name);
    if (existsSync(to)) continue;
    try { renameSync(full, to); } catch { cpSync(full, to); rmSync(full, { force: true }); }
  }
}

async function smokeExe(exe, execImpl, cwd) {
  if (execImpl) { await execImpl(exe, ["--version"], { cwd }); return; }
  await execFileP(exe, ["--version"], { cwd, timeout: 20_000, windowsHide: true });
}

function checkDiskSpace(statfsImpl, dir, neededBytes) {
  try {
    const st = (statfsImpl ?? statfsSync)(dir);
    const free = Number(st.bavail ?? st.bfree) * Number(st.bsize);
    if (free > 0 && free < neededBytes * 2.2) throw new Error(`insufficient disk space for runtime (${Math.round(neededBytes / 1e6)} MB needed, ${Math.round(free / 1e6)} MB free)`);
  } catch (err) {
    if (/insufficient disk space/.test(err.message)) throw err;
  }
}

/** Download + extract one plan into `<root>/<tag>/llama-server.exe`. Returns the written manifest. */
export async function installRuntimePlan(plan, { tag, root, downloadDir, mirrorMode = "auto",
  fetchImpl = globalThis.fetch, execImpl, log = () => {}, signal, statfs, tarExe = "tar.exe",
  downloadImpl = downloadFile, extractZipImpl, execSmokeImpl, probeImpl, job = {} } = {}) {
  const destDir = join(root, tag);
  const staging = join(root, `.staging-${tag}-${process.pid}-${Date.now()}`);
  const totalAll = plan.files.reduce((s, f) => s + (f.size || 0), 0);
  checkDiskSpace(statfs, root, totalAll);
  mkdirSync(downloadDir, { recursive: true });
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true });

  try {
    let priorBytes = 0;
    const t0 = Date.now();
    let lastSampleAt = t0, lastSampleBytes = 0;
    for (const file of plan.files) {
      const zipPath = join(downloadDir, file.name);
      let urls = runtimeAssetUrls(tag, file, mirrorMode);
      if (mirrorMode === "auto") {
        try { urls = await probeUrls(urls, { fetchImpl, probeImpl, timeoutMs: 3000 }); } catch { /* keep order */ }
      }
      await downloadImpl({
        urls, dest: zipPath, sha256: file.sha256, totalBytes: file.size, signal, fetchImpl, log,
        onProgress: (got, size) => {
          const sum = priorBytes + Math.min(got, size || file.size);
          job.downloadedBytes = sum;
          job.totalBytes = totalAll;
          job.progress = totalAll > 0 ? Math.min(0.9, (sum / totalAll) * 0.9) : 0.2;
          const nowMs = Date.now();
          const dtMs = nowMs - lastSampleAt;
          if (dtMs >= 200 || sum >= totalAll) {
            job.speedBps = Math.round((sum - lastSampleBytes) / (dtMs / 1000));
            job.etaSec = totalAll > sum && job.speedBps > 0 ? Math.round((totalAll - sum) / job.speedBps) : 0;
            lastSampleAt = nowMs;
            lastSampleBytes = sum;
          }
        },
      });
      priorBytes += file.size || 0;
      job.progress = totalAll > 0 ? Math.min(0.92, (priorBytes / totalAll) * 0.92) : 0.9;
      const runExtract = extractZipImpl ?? (async (zip, dest) => {
        try { await execFileP(tarExe, ["-xf", zip, "-C", dest], { timeout: 180_000, windowsHide: true }); }
        catch {
          await execFileP("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
            "Expand-Archive -LiteralPath $args[0] -DestinationPath $args[1] -Force", zip, dest],
          { timeout: 180_000, windowsHide: true });
        }
      });
      await runExtract(zipPath, staging);
    }
    const exeFound = findFileRecursive(staging, "llama-server.exe");
    if (!exeFound) throw new Error("llama.cpp archive did not contain llama-server.exe");
    rmSync(destDir, { recursive: true, force: true });
    moveDirContents(dirname(exeFound), destDir);
    moveRemainingDlls(staging, destDir);
    rmSync(staging, { recursive: true, force: true });
    await smokeExe(join(destDir, "llama-server.exe"), execSmokeImpl, destDir);

    const manifest = {
      tag, gpuBackend: plan.gpuBackend, ngl: plan.ngl, exe: "llama-server.exe",
      assets: plan.files.map(({ name, size, sha256, url }) => ({ name, size, sha256, url })),
      installedAt: new Date().toISOString(),
    };
    writeFileAtomic(join(destDir, "manifest.json"), JSON.stringify(manifest, null, 2));
    writeFileAtomic(join(destDir, "NOTICE.txt"), NOTICE);
    for (const file of plan.files) rmSync(join(downloadDir, file.name), { force: true });
    return manifest;
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

/** Builds the `extractImpl` hook for `ModelPackManager`. All external effects are injectable. */
export function makeRuntimeExtractImpl({ apiUrl = DEFAULT_API, now = Date.now, execImpl, statfs,
  tarExe = "tar.exe", downloadImpl, extractZipImpl, execSmokeImpl, probeImpl } = {}) {
  return async function extractImpl({ job, root, packsRoot, settings = {}, fetchImpl, log = () => {}, abort }) {
    job.downloadedBytes = 0; job.totalBytes = 0; job.speedBps = 0; job.etaSec = null;
    const release = await resolveLlamaRelease({
      cacheFile: join(packsRoot || dirname(dirname(root)), "cache", "llama-release.json"),
      fetchImpl: fetchImpl ?? globalThis.fetch, now, signal: abort, apiUrl,
    });
    const driverMajor = await detectNvidiaDriverMajor(execImpl);
    const plans = pickBackendPlans(release.tag, release.assets, driverMajor);
    log(`modelpacks: runtime ${release.tag} plan order ${plans.map((p) => p.gpuBackend).join(" -> ")} (driver major ${driverMajor})`);
    let lastErr = null;
    for (const plan of plans) {
      try {
        const manifest = await installRuntimePlan(plan, {
          tag: release.tag, root, job, downloadDir: join(packsRoot || dirname(dirname(root)), "cache", "runtime-downloads", release.tag),
          mirrorMode: settings.mirrorMode || "auto", fetchImpl, execImpl, log, signal: abort, statfs, tarExe,
          downloadImpl, extractZipImpl, execSmokeImpl, probeImpl,
        });
        job.version = manifest.tag;
        job.gpuBackend = manifest.gpuBackend;
        job.progress = 1;
        return manifest;
      } catch (err) {
        if (abort?.aborted) throw err;
        lastErr = err;
        log(`modelpacks: ${plan.gpuBackend} runtime plan failed (${err.message}); trying fallback`);
      }
    }
    throw lastErr ?? new Error("no llama.cpp runtime plan succeeded");
  };
}
