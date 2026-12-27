// Persistent OfflineTts worker (spawned by tts-local.js): reads JSON lines from stdin and replies with
// JSON lines on stdout. The sherpa-onnx addon is required lazily from the installed runtime folder
// (shared with ASR), so the service process stays free of the native load until a TTS turn speaks.
//   in:  { id, modelDir, text, speed, sid }
//   out: { id, ok:true, sampleRate, numSamples, pcmPath } | { id, ok:false, error }
// The parent encodes the WAV and deletes the temp PCM file in its finally block; this worker never
// exits on a synthesis error, it replies with ok:false and keeps the loop alive.
import { createRequire } from "node:module";
import { existsSync, readdirSync, readFileSync, writeFileSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { detectTtsModel } from "./tts-catalog.js";

const voiceDir = process.argv[2] ?? process.env.CODESKYDIVE_VOICE_DIR ?? "";
let OfflineTts = null;
let runtimeError = null;
const engines = new Map(); // modelDir -> OfflineTts

function discoverPackage() {
  const candidates = [];
  if (voiceDir) {
    const runtime = join(voiceDir, "runtime");
    if (existsSync(runtime)) {
      for (const ver of readdirSync(runtime)) {
        candidates.push(join(runtime, ver, "node_modules", "sherpa-onnx-node"));
      }
    }
  }
  // Repo-root fallback (tests and a runtime installed beside the checkout).
  candidates.push(join(dirname(fileURLToPath(import.meta.url)), "..", "..", "node_modules", "sherpa-onnx-node"));
  return candidates.find((c) => existsSync(join(c, "sherpa-onnx.js")) || existsSync(join(c, "package.json"))) ?? null;
}

function loadRuntime() {
  if (OfflineTts || runtimeError) return;
  try {
    const pkg = discoverPackage();
    if (!pkg) throw new Error("sherpa-onnx-node runtime not found under voice/runtime");
    const req = createRequire(fileURLToPath(import.meta.url));
    const mod = req(pkg);
    OfflineTts = mod.OfflineTts;
    if (!OfflineTts) throw new Error("OfflineTts export missing from the sherpa-onnx runtime");
  } catch (e) {
    runtimeError = e;
  }
}

function engineFor(modelDir) {
  let engine = engines.get(modelDir);
  if (engine) return engine;
  const model = detectTtsModel(modelDir);
  if (!model) throw new Error(`no TTS model files in ${modelDir}`);
  // sherpa-onnx native VITS reads `dataDir` for espeak-ng data (not `espeakDir`).
  const vits = { model: model.model, tokens: model.tokens };
  if (model.lexicon) vits.lexicon = model.lexicon;
  if (model.espeakDir) vits.dataDir = model.espeakDir;
  engine = new OfflineTts({ model: { vits }, numThreads: 2, provider: "cpu" });
  engines.set(modelDir, engine);
  return engine;
}

async function handle(req) {
  loadRuntime();
  if (runtimeError) throw runtimeError;
  const engine = engineFor(req.modelDir);
  if (req.warm) return {}; // load the model now, without synthesizing a throwaway phrase
  const audio = await engine.generateAsync({
    text: String(req.text ?? ""),
    sid: Number.isFinite(Number(req.sid)) ? Number(req.sid) : 0,
    speed: Number.isFinite(Number(req.speed)) ? Number(req.speed) : 1.0,
  });
  const samples = audio.samples instanceof Float32Array ? audio.samples : new Float32Array(audio.samples);
  const pcmPath = join(tmpdir(), `osd-tts-${process.pid}-${req.id}.f32`);
  writeFileSync(pcmPath, Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength));
  return { sampleRate: audio.sampleRate, numSamples: samples.length, pcmPath };
}

process.stdin.setEncoding("utf8");
let buffer = "";
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let nl;
  while ((nl = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (!line) continue;
    let req;
    try { req = JSON.parse(line); } catch { continue; }
    handle(req)
      .then((r) => process.stdout.write(JSON.stringify({ id: req.id, ok: true, ...r }) + "\n"))
      .catch((e) => process.stdout.write(JSON.stringify({ id: req.id, ok: false, error: String(e?.message ?? e) }) + "\n"));
  }
});

// Keep the process alive for the parent's idle timer; a clean stdin close ends it.
process.stdin.on("end", () => process.exit(0));
