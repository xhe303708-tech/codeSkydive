// Local neural TTS model catalog (docs/windows-overhaul-plan.md section 6.4): the built-in bilingual
// sherpa-onnx OfflineTts presets, the folders the user added by hand, download progress, and the file
// layout the local engine loads. Models live in <voiceDir>/tts-models/<id>/; the runtime addon lives
// beside it in <voiceDir>/runtime/<sherpa-version>/node_modules/sherpa-onnx-node (shared with ASR).
import { existsSync, mkdirSync, readdirSync, statSync, rmSync, renameSync } from "node:fs";
import { join } from "node:path";
import { downloadFrom, extract } from "./fetch.js";
import { voiceDirFor, listDirSafe } from "./tts-config.js";

const RELEASE = "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models";
// GitHub releases are intermittently reset from some networks; these proxies carry the same asset.
const GH_MIRRORS = ["https://ghproxy.net/", "https://gh-proxy.com/"];
const mirrored = (url) => GH_MIRRORS.map((m) => m + url);

/**
 * Built-in presets. `archive` is the sherpa-onnx release asset; `files` names what the unpacked folder
 * must hold for detection to pass.
 */
export const TTS_PRESETS = [
  {
    id: "melo-zh-en",
    name: "Melo TTS 中文–English",
    lang: ["zh", "en"],
    sizeMb: 163,
    archive: "vits-melo-tts-zh_en.tar.bz2",
    detail: "Bilingual Chinese and English, natural prosody; about 163 MB",
  },
  {
    id: "vits-zh-fanchen",
    name: "VITS 中文（Fanchen）",
    lang: ["zh"],
    sizeMb: 118,
    archive: "vits-zh-hf-fanchen-C.tar.bz2",
    detail: "Chinese voice model; single speaker",
  },
];

const jobs = new Map();

/** Files under a folder, two levels down, as full paths. */
function walk(dir, depth = 2) {
  let out = [];
  let names = [];
  try { names = readdirSync(dir); } catch { return out; }
  for (const n of names) {
    const p = join(dir, n);
    let s;
    try { s = statSync(p); } catch { continue; }
    if (s.isDirectory()) { if (depth > 0) out = out.concat(walk(p, depth - 1)); }
    else out.push(p);
  }
  return out;
}

const onnxFiles = (all) => all.filter((f) => /\.onnx$/i.test(f));
const largestOnnx = (files) => files
  .map((f) => ({ f, size: (() => { try { return statSync(f).size; } catch { return 0; } })() }))
  .sort((a, b) => b.size - a.size)[0]?.f ?? null;

/**
 * Detects an OfflineTts model in `dir`: a tokens.txt and an .onnx model are required.
 * Returns the resolved model paths, or null when the folder holds no loadable TTS model.
 */
export function detectTtsModel(dir) {
  const all = walk(dir);
  const tokens = all.find((f) => /tokens\.txt$/i.test(f));
  if (!tokens) return null;
  const onnx = all.find((f) => /[\\/]model\.onnx$/i.test(f)) ?? largestOnnx(onnxFiles(all));
  if (!onnx) return null;
  const lexicon = all.find((f) => /lexicon\.txt$/i.test(f)) ?? null;
  const dictDir = existsSync(join(dir, "dict")) ? join(dir, "dict") : null;
  const espeakDir = existsSync(join(dir, "espeak-ng-data")) ? join(dir, "espeak-ng-data") : null;
  return { model: onnx, tokens, lexicon, dictDir, espeakDir };
}

const modelRoot = (voiceDir) => join(voiceDir, "tts-models");

export function modelDir(id, opts = {}) {
  return join(modelRoot(voiceDirFor(opts)), id);
}

function presetUrls(preset) {
  const url = `${RELEASE}/${preset.archive}`;
  return [url, ...mirrored(url)];
}

/**
 * Lists every known model with its install state. The returned array (not a wrapper object) is what the
 * local engine and tests consume; HTTP routes wrap it in `{ ok: true, models }`.
 * @param {{ voiceDir?: string, stateDir?: string }} [opts]
 */
export function listModels(opts = {}) {
  const root = modelRoot(voiceDirFor(opts));
  const known = TTS_PRESETS.map((p) => describe(p, root, false));
  // Folders a user added by hand (or an unpacked archive that used another id).
  for (const name of listDirSafe(root)) {
    if (known.some((m) => m.id === name)) continue;
    const dir = join(root, name);
    if (detectTtsModel(dir)) known.push(describe({ id: name, name: name, lang: [], sizeMb: 0, archive: null }, root, true));
  }
  return known;
}

function describe(preset, root, custom) {
  const dir = join(root, preset.id);
  const detected = existsSync(dir) ? detectTtsModel(dir) : null;
  const job = jobs.get(preset.id);
  const installed = !!detected;
  return {
    id: preset.id,
    name: preset.name,
    detail: preset.detail ?? "",
    lang: preset.lang ?? [],
    sizeMb: preset.sizeMb ?? 0,
    installed,
    downloading: job?.state === "downloading",
    progress: job?.progress ?? (installed ? 1 : 0),
    error: job?.error ?? null,
    path: dir,
    custom,
  };
}

/** Installs a preset model at once; listModels() shows the download progress until it settles. */
export function install(id, opts = {}) {
  const preset = TTS_PRESETS.find((p) => p.id === id);
  if (!preset) throw new Error(`unknown TTS model: ${id}`);
  if (jobs.get(id)?.state === "downloading") return;
  const job = { state: "downloading", progress: 0, error: null, abort: new AbortController() };
  jobs.set(id, job);
  run(preset, job, opts).then(
    () => { jobs.delete(id); },
    (err) => {
      job.state = job.abort.signal.aborted ? "idle" : "failed";
      job.error = job.abort.signal.aborted ? null : err.message;
    });
}

async function run(preset, job, opts) {
  const root = modelRoot(voiceDirFor(opts));
  mkdirSync(root, { recursive: true });
  mkdirSync(join(root, "downloads"), { recursive: true });
  const archive = join(root, "downloads", `${preset.id}.archive`);
  const unpacking = join(root, `${preset.id}.unpacking`);
  rmSync(unpacking, { recursive: true, force: true });
  let succeeded = false;
  try {
    await downloadFrom(presetUrls(preset), archive, {
      signal: job.abort.signal,
      onProgress: (got, total) => { job.progress = total > 0 ? Math.min(0.99, got / total) : 0; },
    });
    await extract(archive, unpacking);
    // The archive may nest one folder; move whichever folder holds the model files into the model dir.
    const inner = detectTtsModel(unpacking) ? unpacking : detectTtsModel(join(unpacking, listDirSafe(unpacking)[0] ?? ""))
      ? join(unpacking, listDirSafe(unpacking)[0])
      : null;
    if (!inner) throw new Error("the archive holds no loadable TTS model (tokens.txt with an .onnx)");
    const dest = join(root, preset.id);
    rmSync(dest, { recursive: true, force: true });
    renameSync(inner, dest);
    rmSync(unpacking, { recursive: true, force: true });
    rmSync(archive, { force: true });
    succeeded = true;
    job.progress = 1;
  } finally {
    // On abort/cancel/error, drop the partial archive and the staging folder so no temp model bytes linger.
    if (!succeeded) {
      rmSync(archive, { force: true });
      rmSync(unpacking, { recursive: true, force: true });
    }
  }
}

export function cancel(id) { jobs.get(id)?.abort.abort(); }

/** Deletes a downloaded model folder (a folder the user registered by path stays on disk). */
export function remove(id, opts = {}) {
  cancel(id);
  jobs.delete(id);
  rmSync(modelDir(id, opts), { recursive: true, force: true });
}
