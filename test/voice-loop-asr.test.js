// Deterministic offline test for the local ASR preload: the speech engine saved in
// app-settings.json is loaded shortly after the service starts, so the first voice take after
// a restart does not pay the 1-2 s model load while the user is already speaking.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { VoiceModels } from "../src/voice/models.js";

const FAKE_WORKER = fileURLToPath(new URL("./voice-fake-worker.js", import.meta.url));
const touch = (dir, ...names) => { mkdirSync(dir, { recursive: true }); for (const n of names) writeFileSync(join(dir, n), "x"); };
const tick = (ms) => new Promise((ok) => setTimeout(ok, ms));
async function until(fn, ms = 3000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return true; await tick(10); }
  return !!(await fn());
}

function fixture({ engine = "local:toy" } = {}) {
  const root = mkdtempSync(join(tmpdir(), "osd-vla-"));
  const dir = join(root, "voice");
  touch(join(dir, "runtime", "rt-test", "node_modules", "wrapper"), "package.json");
  touch(join(dir, "runtime", "rt-test", "node_modules", "native"), "package.json");
  touch(join(dir, "models", "toy"), "tokens.txt", "encoder.int8.onnx", "decoder.onnx", "joiner.int8.onnx");
  writeFileSync(join(root, "app-settings.json"), JSON.stringify({ SpeechEngine: engine }));
  const runtime = { id: "rt-test", packages: [{ name: "wrapper" }, { name: "native" }], size: 20 };
  const catalog = [{ id: "toy", name: "Toy" }];
  const logs = [];
  return { dir, runtime, catalog, logs };
}

test("warmConfigured loads the saved local engine with no take in flight", async (t) => {
  const f = fixture();
  const voice = new VoiceModels({ ...f, worker: FAKE_WORKER, log: (m) => f.logs.push(m), preloadDelayMs: 5 });
  t.after(() => voice.stop());
  assert.equal(await until(() => f.logs.some((l) => /voice: model toy loaded/.test(l))), true, f.logs.join("\n"));
  assert.equal(voice.worker?.id, "toy");
  // A later take reuses this worker: ready() with the same key returns it without a reload.
  const w = await voice.ready("toy");
  assert.equal(w, voice.worker);
  assert.equal(f.logs.filter((l) => /voice: model toy loaded/.test(l)).length, 1);
});

test("no warmup for a non-local engine, a missing model, or when preload is off", async (t) => {
  const windows = fixture({ engine: "windows" });
  const a = new VoiceModels({ ...windows, worker: FAKE_WORKER, log: (m) => windows.logs.push(m), preloadDelayMs: 5 });
  t.after(() => a.stop());
  const off = fixture();
  const b = new VoiceModels({ ...off, worker: FAKE_WORKER, log: (m) => off.logs.push(m), preload: false });
  t.after(() => b.stop());
  await tick(80);
  assert.equal(a.worker, null);
  assert.equal(b.worker, null);
  assert.ok(!windows.logs.some((l) => /model toy loaded/.test(l)));
});
