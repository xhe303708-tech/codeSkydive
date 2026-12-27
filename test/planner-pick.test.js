// The planner a command-bar task runs on without a named provider: live video, the saved pick, a model the
// user set up, else the configured provider.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_PROVIDER } from "../src/config.js";
import { plannerName, ownPlanner, isPreset } from "../src/agent/planner-pick.js";
import { modelStatus } from "../src/status.js";
import { Reach } from "../src/agent/reach.js";

const OWN = { name: "my-key", baseUrl: "https://api.example.com/v1", model: "m", apiKey: "sk-test" };

function rt({ providers = [{ ...DEFAULT_PROVIDER }], provider, agent = {}, explicitProvider } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "osd-pick-"));
  const cfg = { providers, provider: provider ?? providers[0], agent, logDir: dir, explicitProvider };
  return { cfg, log() {}, engine: { x: {} } };
}

const down = () => new Reach(async () => false);
const up = (p) => { const r = new Reach(async () => true); r.mark(p, true); return r; };

test("the shipped preset is recognised; an edited one is the user's own", () => {
  assert.equal(isPreset({ ...DEFAULT_PROVIDER }), true);
  assert.equal(isPreset({ ...DEFAULT_PROVIDER, baseUrl: "http://127.0.0.1:11434/v1" }), false);
  assert.equal(ownPlanner(rt({ providers: [{ ...DEFAULT_PROVIDER, model: "llama" }] }).cfg, {}, down()), DEFAULT_PROVIDER.name);
});

test("a model the user set up keeps the task: own key, a menu pick, a running preset, CODESKYDIVE_PROVIDER", () => {
  assert.equal(plannerName(rt({ providers: [OWN, { ...DEFAULT_PROVIDER }] }), {}, down()), "my-key");
  assert.equal(plannerName(rt({ agent: { provider: DEFAULT_PROVIDER.name } }), {}, down()), DEFAULT_PROVIDER.name);
  const r = rt();
  assert.equal(plannerName(r, {}, up(r.cfg.provider)), DEFAULT_PROVIDER.name);
  assert.equal(plannerName(rt({ explicitProvider: true }), {}, down()), DEFAULT_PROVIDER.name);
});

test("with no own model chosen, the configured provider is the planner", () => {
  const r = rt();
  assert.equal(plannerName(r, {}, down()), DEFAULT_PROVIDER.name);
  assert.deepEqual(modelStatus(r).agent, { provider: DEFAULT_PROVIDER.name, model: DEFAULT_PROVIDER.model, kind: "local", source: "local" });
});

test("the model status follows a provider picked in Settings", () => {
  const r = rt({ providers: [OWN, { ...DEFAULT_PROVIDER }], agent: { provider: "my-key" } });
  assert.deepEqual(modelStatus(r).agent, { provider: "my-key", model: "m", kind: "hosted", source: "key" });
});
