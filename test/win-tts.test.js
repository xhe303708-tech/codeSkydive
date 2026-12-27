// TTS pipeline contract (Lane 6, plan 6.4 / 6.8): pure WAV encoder, cloud probe with fake
// fetch, settings atomic round-trip in a temp dir, speak route system fallback. No worker
// is spawned, no model downloaded, no real API call.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { mkdtempSync, rmSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { tryImport, pick, makeReq, makeRes, resJson, tmpStateDir } from "./win-test-helpers.mjs";

let local = null;
let cloud = null;
let config = null;
let routes = null;
let catalog = null;
const PENDING_LOCAL = "pending module: src/voice/tts-local.js (Lane 6)";
const PENDING_CLOUD = "pending module: src/voice/tts-cloud.js (Lane 6)";
const PENDING_CONFIG = "pending module: src/voice/tts-config.js (Lane 6)";
const PENDING_ROUTES = "pending module: src/voice/tts-routes.js (Lane 6)";
const PENDING_CATALOG = "pending module: src/voice/tts-catalog.js (Lane 6)";

const tmp = tmpStateDir("osd-win-tts-");
const prevVoiceDir = process.env.CODESKYDIVE_VOICE_DIR;
after(() => {
  tmp.cleanup();
  if (prevVoiceDir == null) delete process.env.CODESKYDIVE_VOICE_DIR;
  else process.env.CODESKYDIVE_VOICE_DIR = prevVoiceDir;
});

before(async () => {
  local = await tryImport("../src/voice/tts-local.js", import.meta);
  cloud = await tryImport("../src/voice/tts-cloud.js", import.meta);
  config = await tryImport("../src/voice/tts-config.js", import.meta);
  routes = await tryImport("../src/voice/tts-routes.js", import.meta);
  catalog = await tryImport("../src/voice/tts-catalog.js", import.meta);
});

function sineSamples(n = 8000, rate = 16000, hz = 440) {
  const s = new Float32Array(n);
  for (let i = 0; i < n; i++) s[i] = Math.sin((2 * Math.PI * hz * i) / rate) * 0.5;
  return s;
}

test("encodeWavPcm16 writes a valid 16-bit mono WAV; non-silent detector matches", (t) => {
  if (!local) return t.skip(PENDING_LOCAL);
  const encode = pick(local, ["encodeWavPcm16"]);
  const silent = pick(local, ["isNonSilentSamples"]);
  if (!encode || !silent) return t.skip("encoder helpers not exported");
  const samples = sineSamples(8000);
  const wav = encode(samples, 16000);
  assert.ok(Buffer.isBuffer(wav));
  assert.equal(wav.toString("ascii", 0, 4), "RIFF");
  assert.equal(wav.toString("ascii", 8, 12), "WAVE");
  assert.equal(wav.readUInt32LE(24), 16000, "sample rate");
  assert.equal(wav.readUInt16LE(22), 1, "mono");
  assert.equal(wav.readUInt16LE(34), 16, "16 bits per sample");
  assert.equal(wav.length, 44 + 2 * samples.length, "header + Int16 samples");
  assert.equal(silent(samples), true, "sine is non-silent");
  assert.equal(silent(new Float32Array(8000)), false, "all-zero is silent");
});

test("worker failure: partial PCM temp file is removed on exit and on error reply", async (t) => {
  if (!local) return t.skip(PENDING_LOCAL);
  const synth = pick(local, ["synthesizeLocal"]);
  const stop = pick(local, ["clearLocalCache"]);
  if (!synth) return t.skip("synthesizeLocal not exported");

  const voice = mkdtempSync(join(tmpdir(), "osd-tts-fail-"));
  const modelDir = join(voice, "tts-models", "fake-model");
  mkdirSync(modelDir, { recursive: true });
  writeFileSync(join(modelDir, "tokens.txt"), "<unk>");
  writeFileSync(join(modelDir, "model.onnx"), "x");

  const worker = join(voice, "fake-worker.mjs");
  writeFileSync(worker, [
    "import { writeFileSync } from \"node:fs\";",
    "import { join } from \"node:path\";",
    "import { tmpdir } from \"node:os\";",
    "const mode = process.env.CODESKYDIVE_TTS_FAKE_MODE === \"error\" ? \"error\" : \"exit\";",
    "process.stdin.setEncoding(\"utf8\");",
    "process.stdin.on(\"data\", (c) => {",
    "  const nl = c.indexOf(\"\\n\");",
    "  const msg = JSON.parse(c.slice(0, nl));",
    "  const pcm = join(tmpdir(), `osd-tts-${process.pid}-${msg.id}.f32`);",
    "  writeFileSync(pcm, Buffer.alloc(128, 1));",
    "  if (mode === \"error\") console.log(JSON.stringify({ id: msg.id, ok: false, error: \"boom\" }));",
    "  else process.exit(2);",
    "});",
  ].join("\n"));

  const prevWorker = process.env.CODESKYDIVE_TTS_WORKER;
  const prevMode = process.env.CODESKYDIVE_TTS_FAKE_MODE;
  process.env.CODESKYDIVE_TTS_WORKER = worker;
  const leftovers = () => readdirSync(tmpdir()).filter((n) => n.startsWith("osd-tts-") && n.endsWith(".f32"));

  try {
    // Worker dies before replying: the predicted partial PCM must be cleaned up on the exit path.
    process.env.CODESKYDIVE_TTS_FAKE_MODE = "exit";
    await assert.rejects(() => synth("hello", { modelId: "fake-model", voiceDir: voice }), /exited|timed out/);
    assert.deepEqual(leftovers(), [], "no partial PCM left after worker exit");

    // Worker replies with an error: rejection, no lingering PCM.
    process.env.CODESKYDIVE_TTS_FAKE_MODE = "error";
    await assert.rejects(() => synth("hello", { modelId: "fake-model", voiceDir: voice }), /boom/);
    assert.deepEqual(leftovers(), [], "no PCM left after error reply");
  } finally {
    if (prevWorker == null) delete process.env.CODESKYDIVE_TTS_WORKER; else process.env.CODESKYDIVE_TTS_WORKER = prevWorker;
    if (prevMode == null) delete process.env.CODESKYDIVE_TTS_FAKE_MODE; else process.env.CODESKYDIVE_TTS_FAKE_MODE = prevMode;
    stop?.();
    rmSync(voice, { recursive: true, force: true });
  }
});

test("probeCloudTts: JSON error at 200 is unsupported; audio bytes are supported; 404 unsupported", async (t) => {
  if (!cloud) return t.skip(PENDING_CLOUD);
  const probe = pick(cloud, ["probeCloudTts"]);
  if (!probe) return t.skip("probeCloudTts not exported");
  const jsonErr = () => new Response(JSON.stringify({ error: { message: "model not found" } }), {
    status: 200, headers: { "content-type": "application/json" },
  });
  const audio = () => new Response(Buffer.concat([Buffer.alloc(256, 1)]), {
    status: 200, headers: { "content-type": "audio/mpeg" },
  });
  const notFound = () => new Response("nope", { status: 404, headers: { "content-type": "text/plain" } });
  const opts = { baseUrl: "http://127.0.0.1:1/v1", apiKey: "fake-test-key" };
  assert.equal((await probe({ fetchImpl: jsonErr, ...opts })).supported, false);
  assert.equal((await probe({ fetchImpl: audio, ...opts })).supported, true);
  assert.equal((await probe({ fetchImpl: notFound, ...opts })).supported, false);
});

test("tts settings: defaults, atomic write round-trip, invalid values rejected", (t) => {
  if (!config) return t.skip(PENDING_CONFIG);
  const read = pick(config, ["readTtsSettings"]);
  const write = pick(config, ["writeTtsSettings"]);
  if (!read || !write) return t.skip("settings helpers not exported");
  const defaults = read({ stateDir: tmp.dir });
  assert.equal(defaults.engine, "auto");
  assert.equal(defaults.speakMode, "final");
  assert.equal(defaults.modelId, "melo-zh-en");
  assert.equal(defaults.cloudModel, "tts-1", "cloud model defaults to tts-1");
  // The local modelId must not bleed into the cloud model, and a cloudModel patch persists.
  write({ modelId: "vits-zh-fanchen", cloudModel: "gpt-4o-mini" }, { stateDir: tmp.dir });
  const persisted = read({ stateDir: tmp.dir });
  assert.equal(persisted.modelId, "vits-zh-fanchen");
  assert.equal(persisted.cloudModel, "gpt-4o-mini");
  write({ cloudModel: "   " }, { stateDir: tmp.dir });
  assert.equal(read({ stateDir: tmp.dir }).cloudModel, "tts-1", "blank cloudModel falls back to default");
  assert.ok(existsSync(join(tmp.dir, "tts-settings.json")), "settings file written");
});

test("synthesizeCloud: sends the cloud model id (tts-1 by default); no local modelId collision", async (t) => {
  if (!cloud) return t.skip(PENDING_CLOUD);
  const synth = pick(cloud, ["synthesizeCloud"]);
  if (!synth) return t.skip("synthesizeCloud not exported");
  let captured = null;
  const fetchImpl = async (url, opts) => {
    captured = JSON.parse(opts.body);
    return new Response(Buffer.alloc(256, 1), { status: 200, headers: { "content-type": "audio/mpeg" } });
  };
  const out = await synth("你好", { baseUrl: "http://127.0.0.1:1/v1", apiKey: "fake-test-key", fetchImpl });
  assert.ok(Buffer.isBuffer(out.audio));
  assert.equal(captured.model, "tts-1", "default cloud model id reaches the provider");
  const out2 = await synth("hi", { baseUrl: "http://127.0.0.1:1/v1", apiKey: "fake-test-key", model: "gpt-4o-mini", fetchImpl });
  assert.equal(captured.model, "gpt-4o-mini", "explicit cloud model id reaches the provider");
  assert.ok(Buffer.isBuffer(out2.audio));
});

test("catalog: preset detail strings carry no Markdown bold markers", (t) => {
  if (!catalog) return t.skip(PENDING_CATALOG);
  const list = pick(catalog, ["listModels"]);
  if (!list) return t.skip("listModels not exported");
  const models = list({ voiceDir: tmp.dir });
  assert.ok(models.length > 0);
  for (const m of models) assert.doesNotMatch(m.detail ?? "", /\*\*/, `detail for ${m.id} has no **`);
});

test("speak route: engine=system returns JSON fallback; local/auto with no model falls back", async (t) => {
  if (!routes) return t.skip(PENDING_ROUTES);
  const ttsRoute = pick(routes, ["ttsRoute"]);
  if (!ttsRoute) return t.skip("ttsRoute not exported");
  process.env.CODESKYDIVE_VOICE_DIR = mkdtempSync(join(tmpdir(), "osd-empty-voice-"));

  const call = async (body) => {
    const req = makeReq({ method: "POST", path: "/voice/tts/speak", body });
    const res = makeRes();
    await ttsRoute(req, res, new URL("/voice/tts/speak", "http://h"));
    return { status: res.status, body: resJson(res), contentType: res.headers["content-type"] };
  };

  let r = await call({ text: "你好", engine: "system" });
  assert.equal(r.status, 200);
  assert.match(r.contentType ?? "", /application\/json/);
  assert.equal(r.body.fallback, "system");

  r = await call({ text: "hello", engine: "local" });
  assert.equal(r.status, 200);
  assert.equal(r.body.fallback, "system", "missing local model falls back to system voice");

  r = await call({ text: "hello", engine: "auto" });
  assert.equal(r.status, 200);
  assert.equal(r.body.fallback, "system", "auto with no local/cloud probe falls back");
});
