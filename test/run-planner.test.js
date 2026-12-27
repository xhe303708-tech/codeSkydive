// RunPlanner selects providers and builds planner brains without constructing a RunManager.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChatBrain } from "../src/agent/chat.js";
import { RunPlanner } from "../src/agent/run-planner.js";

const OWN = { name: "own", baseUrl: "https://api.example.com/v1", model: "m", apiKey: "sk-test" };

function rt() {
  return {
    cfg: { provider: { ...OWN }, providers: [{ ...OWN }], agent: {}, logDir: mkdtempSync(join(tmpdir(), "osd-planner-")) },
    log: () => {},
    engine: { x: {} },
  };
}

test("RunPlanner finds a configured provider and builds its chat brain", () => {
  const planner = new RunPlanner({ rt: rt() });
  assert.equal(planner.provider().name, "own");
  assert.equal(planner.provider("own").model, "m");
  assert.throws(() => planner.provider("missing"), /unknown provider "missing"/);
  const brain = planner.brain(OWN, {});
  assert.ok(brain instanceof ChatBrain);
  assert.equal(brain.name, "own");
  assert.equal(brain.model, "m");
});

test("RunPlanner refuses a realtime brain unless live video is enabled", () => {
  const planner = new RunPlanner({ rt: rt() });
  assert.throws(() => planner.brain({ name: "live", realtime: "gemini-live", model: "live-m" }, {}), /enable agent\.realtime/);
});
