// Per-agent connection owner wiring: tool dispatcher calls and built-in agent runs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Engine } from "../src/engine.js";
import { ToolDispatcher } from "../src/tool-dispatcher.js";
import { ToolState } from "../src/tool-state.js";
import { RunManager } from "../src/agent/runs.js";
import { currentConnectionOwner, runWithConnection } from "../src/executor/connection-context.js";
import { NativeClient } from "../src/executor/native/client.js";
import { lifecycleOps } from "../src/executor/native/lifecycle-ops.js";
import { fakeHelper, socketPath } from "./native-fake.js";

test("ToolDispatcher runs each call under its agent connection owner", async () => {
  const seen = [];
  const scheduler = { run: async (fn) => fn() };
  const x = {
    concurrent: true,
    async ax() { return "1 standard window\n\t2 button OK"; },
    async type() { seen.push(currentConnectionOwner()); },
    async reset() {},
  };
  const dispatcher = new ToolDispatcher({
    cfg: { mcpOutputMode: "compatible" },
    log: () => {},
    engine: new Engine(x, null, { pollMs: 1 }),
    scheduler,
    state: new ToolState(),
  });
  await dispatcher.call("act", { app: "Notes", steps: [{ type: "hi" }], state: "none" }, "cli", { owner: "session:42" });
  await dispatcher.call("act", { app: "Notes", steps: [{ type: "hi" }], state: "none" }, "cli");
  assert.deepEqual(seen, ["session:42", "client:cli"]);
  assert.equal(currentConnectionOwner(), "default", "the caller's context is restored");

  // Discovery tools also run inside the owner context.
  const discovery = new ToolDispatcher({
    cfg: {}, log: () => {}, engine: {}, scheduler: { run: () => assert.fail("no lane") }, state: new ToolState(),
    discovery: {
      handles: (name) => name === "execute_action",
      call: async () => { seen.push(currentConnectionOwner()); return { isError: false, content: [] }; },
    },
  });
  await discovery.call("execute_action", { action_id: "x" }, "cli", { owner: "session:7" });
  assert.equal(seen.at(-1), "session:7");
});

test("RunManager.start wraps built-in agent work in the stable agent:built-in owner", () => {
  const runs = Object.create(RunManager.prototype);
  runs.startRun = function () { return currentConnectionOwner(); };
  assert.equal(currentConnectionOwner(), "default");
  assert.equal(runs.start("open the notes", {}), "agent:built-in");
  assert.equal(currentConnectionOwner(), "default", "the caller's context is restored after start returns");
  const nested = runWithConnection("caller-owner", () => runs.start("again", {}));
  assert.equal(nested, "agent:built-in", "built-in agent work always uses its own stable owner");
  assert.equal(currentConnectionOwner(), "default");
});

test("reset() under an agent owner reaches the helper on that owner's channel", async () => {
  const path = socketPath();
  const h = await fakeHelper(path);
  const client = new NativeClient({ path, launch: null });
  const fake = { client, names: { resolve: async (app) => app }, log: () => {} };
  try {
    await runWithConnection("agent:a", async () => {
      await client.call("ax", { app: "Notes" });
      await lifecycleOps.reset.call(fake, "Notes");
    });
    assert.deepEqual(h.ops(), ["ax", "reset"]);
    assert.equal(h.seen[1].id, 2, "reset shares the agent channel's id sequence");
    assert.equal(client.channel("default").sock, null, "the default channel was never opened");
  } finally {
    client.close();
    await h.close();
  }
});
