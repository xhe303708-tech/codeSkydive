// The command bar's Agent menu switches the planner at once: live video, a picked provider and its sources.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RunManager } from "../src/agent/runs.js";
import { RealtimeBrain } from "../src/agent/realtime.js";
import { modelStatus } from "../src/status.js";

const OWN = { name: "gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-3-flash", convention: "norm1000" };
const LOCAL = { name: "local-qwen4", baseUrl: "http://127.0.0.1:8130/v1", model: "qwen4", convention: "norm1000" };
const LIVE = { name: "gemini-live", baseUrl: "", realtime: "gemini-live", model: "gemini-3.1-flash-live-preview", convention: "norm1000", stream: true };
const ON = { decider: "local", provider: "gemini-live", realtime: true };

function manager({ providers = [LOCAL, OWN, LIVE], agent = {}, fakePlanner = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "osd-decider-"));
  const file = join(dir, "config.json");
  writeFileSync(file, JSON.stringify({ provider: LOCAL.name, providers, agent }));
  const cfg = { file, provider: { ...LOCAL }, providers: providers.map((p) => ({ ...p })), agent, logDir: dir };
  const rt = { cfg, log: () => {}, engine: { x: {} }, run: (fn) => fn() };
  return { runs: new RunManager(rt, fakePlanner ? { planner: () => null } : {}), rt, file };
}

const info = (runs) => runs.deciderInfo();

test("live video on: the Live provider plans with a realtime brain", () => {
  const { runs } = manager({ agent: ON, fakePlanner: false });
  assert.equal(info(runs).provider, "gemini-live");
  const brain = runs.brain(runs.provider(undefined, ON), ON);
  assert.ok(brain instanceof RealtimeBrain);
  assert.match(brain.url, /^wss:\/\/generativelanguage\.googleapis\.com\//, "an empty baseUrl falls back to the Live endpoint");
});

test("live video off: a realtime pick is refused", () => {
  const { runs } = manager({ agent: { ...ON, realtime: false }, fakePlanner: false });
  assert.throws(() => runs.brain({ ...LIVE }, { ...ON, realtime: false }), /enable agent.realtime/);
});

test("live video on: the model status names the Live model", () => {
  const { runs, rt } = manager({ agent: ON });
  const a = modelStatus(rt).agent;
  assert.deepEqual([a.provider, a.kind, a.source], ["gemini-live", "streaming", "live"]);
});

test("live video on and off from the command bar, back to the model it replaced", () => {
  const { runs, file } = manager();
  runs.setDecider({ decider: "auto", provider: OWN.name });
  assert.equal(info(runs).realtime, false);
  assert.equal(info(runs).live_provider, LIVE.name, "the first realtime provider is offered by default");
  let i = runs.setDecider({ realtime: true, provider: LIVE.name });
  assert.equal(i.realtime, true);
  assert.equal(i.provider, LIVE.name);
  assert.equal(i.decider, "local", "live video is the built-in planner");
  const agent = JSON.parse(readFileSync(file, "utf8")).agent;
  assert.deepEqual([agent.realtime, agent.provider, agent.beforeLive], [true, LIVE.name, OWN.name]);
  i = runs.setDecider({ realtime: false });
  assert.equal(i.realtime, false);
  assert.equal(i.provider, OWN.name, "off returns to the model live video replaced");
  assert.equal(JSON.parse(readFileSync(file, "utf8")).agent.realtime, undefined);
});

test("picking a live service as the model turns live video on; picking another model turns it off", () => {
  const { runs } = manager();
  runs.setDecider({ decider: "local", provider: OWN.name });
  assert.equal(runs.setDecider({ decider: "local", provider: LIVE.name }).realtime, true);
  const i = runs.setDecider({ decider: "local", provider: OWN.name });
  assert.equal(i.realtime, false);
  assert.equal(i.provider, OWN.name);
  assert.equal(i.providers.find((p) => p.name === OWN.name).source, "key");
  assert.equal(i.providers.find((p) => p.name === LIVE.name).source, "live");
});

test("live video on with no service set up is refused with the next step", () => {
  const { runs } = manager({ providers: [LOCAL, OWN] });
  assert.throws(() => runs.setDecider({ realtime: true }), /Live video/);
});

test("the menu offers Doubao and Gemini Live before they are set up; picking Doubao adds it and turns live video on", () => {
  const { runs, file } = manager({ providers: [LOCAL, OWN] });
  const lives = info(runs).providers.filter((p) => p.kind === "streaming");
  assert.deepEqual(lives.map((p) => [p.name, p.label, p.setup]), [["gemini-live", "Gemini Live", false], ["doubao-live", "Doubao Seed-Realtime 1.0", false]]);
  const i = runs.setDecider({ realtime: true, provider: "doubao-live" });
  assert.equal(i.realtime, true);
  assert.equal(i.provider, "doubao-live");
  const root = JSON.parse(readFileSync(file, "utf8"));
  assert.deepEqual(root.providers.find((p) => p.name === "doubao-live"), { name: "doubao-live", realtime: "doubao", model: "1.3.0.0", convention: "norm1000", stream: true });
  assert.equal(info(runs).providers.find((p) => p.name === "doubao-live").setup, undefined, "listed from the config now");
});
