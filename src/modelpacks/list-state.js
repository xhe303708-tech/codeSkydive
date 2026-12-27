// Read-only catalog state shaping for the Settings pane: one card per model pack plus the shared
// runtime block. Pure functions over the install jobs and on-disk layout; no process or network.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { packTotalBytes } from "./catalog.js";
import { dirSizeBytes } from "./settings.js";

/** Read the installed runtime manifest (`manifest.json`) next to the executable, or null. */
export function readRuntimeManifest(runtimeDir) {
  try {
    const tag = readdirSync(runtimeDir).find((t) => existsSync(join(runtimeDir, t, "llama-server.exe")));
    if (!tag) return null;
    return JSON.parse(readFileSync(join(runtimeDir, tag, "manifest.json"), "utf8"));
  } catch { return null; }
}

/** One model-pack card for `list()`. */
export function packCard(entry, { job, installed, dir }) {
  const total = packTotalBytes(entry);
  return {
    id: entry.id, name: entry.name, detail: entry.detail, languages: entry.languages,
    sizeBytes: total, vramEstimate: entry.vramEstimateMiB, license: entry.license,
    licenseUrl: entry.licenseUrl, upstreamUrl: entry.upstreamUrl,
    recommended: entry.badges?.includes("Recommended") ?? false,
    installed, state: job?.state ?? (installed ? "installed" : "not-installed"),
    progress: job?.progress ?? 0, downloadedBytes: job?.downloadedBytes ?? 0, totalBytes: total,
    speedBps: job?.speedBps ?? 0, etaSec: job?.etaSec ?? null, error: job?.error ?? null,
    dir, dirSizeBytes: installed ? dirSizeBytes(dir) : 0, enabledFor: entry.enabledFor,
  };
}

/** Shared runtime block for `list()`. `progress`/`downloadedBytes` are 0..1 / byte counters. */
export function runtimeCard({ job, manifest, runtimeDir, installed }) {
  return {
    installed, state: job?.state ?? (installed ? "installed" : "not-installed"),
    progress: job?.progress ?? 0, error: job?.error ?? null,
    version: job?.version ?? manifest?.tag ?? null,
    downloadedBytes: job?.downloadedBytes ?? 0, totalBytes: job?.totalBytes ?? 0,
    speedBps: job?.speedBps ?? 0, etaSec: job?.etaSec ?? null,
    gpuBackend: job?.gpuBackend ?? manifest?.gpuBackend ?? null,
    path: runtimeDir, sizeBytes: installed ? dirSizeBytes(runtimeDir) : 0,
  };
}
