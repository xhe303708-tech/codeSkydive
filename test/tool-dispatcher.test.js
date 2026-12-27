// The tool dispatcher and its state are usable apart from Runtime: lanes and discovery are
// injected ports, and per-call state lives in ToolState.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Engine } from "../src/engine.js";
import { ToolDispatcher } from "../src/tool-dispatcher.js";
import { ToolState } from "../src/tool-state.js";

test("ToolState.keepWidth remembers the last screenshot width per app", () => {
  const state = new ToolState();
  assert.deepEqual(state.keepWidth("act", { app: "Notes", steps: [] }), { app: "Notes", steps: [] });
  state.keepWidth("observe", { app: "Notes", max_width: 1000 });
  assert.equal(state.keepWidth("act", { app: "Notes", steps: [] }).max_width, 1000);
  assert.equal(state.keepWidth("observe", { app: "剪映" }).max_width, undefined);
  assert.equal(state.keepWidth("observe", { app: "Notes", compact: true }).max_width, 1000);
});

test("ToolDispatcher dispatches through an injected scheduler and ToolState", async () => {
  const runs = [];
  const scheduler = { run: async (fn, options) => { runs.push(options); return fn(); } };
  const state = new ToolState();
  const x = {
    concurrent: true,
    async ax() { return "1 standard window\n\t2 button OK"; },
    async type() {},
    async reset() {},
  };
  const dispatcher = new ToolDispatcher({
    cfg: { mcpOutputMode: "compatible" },
    log: () => {},
    engine: new Engine(x, null, { pollMs: 1 }),
    scheduler,
    state,
  });

  const obs = await dispatcher.call("observe", { app: "Notes" }, "test-client", { owner: "session:1" });
  assert.equal(obs.isError, undefined);
  assert.equal(state.latest.get("Notes"), "1 standard window\n\t2 button OK");
  assert.equal(runs.at(-1).owner, "session:1");
  assert.equal(runs.at(-1).app, "Notes");
  assert.equal(runs.at(-1).shared, false);
  assert.equal(runs.at(-1).label, "test-client observe Notes");
  assert.equal(runs.at(-1).signal, null);

  const act = await dispatcher.call("act", { app: "Notes", steps: [{ type: "hi" }], state: "none" }, "test-client", { owner: "session:1" });
  assert.equal(act.isError, false);
  assert.equal(runs.at(-1).label, "test-client act Notes");
  assert.equal(runs.at(-1).owner, "session:1");
});

test("ToolDispatcher routes discovery tools through its injected port", async () => {
  const seen = [];
  const scheduler = { run: () => assert.fail("discovery must not take a lane") };
  const dispatcher = new ToolDispatcher({
    cfg: {},
    log: () => {},
    engine: {},
    scheduler,
    state: new ToolState(),
    discovery: {
      handles: (name) => name === "execute_action",
      call: async (...args) => {
        seen.push(args);
        return { content: [{ type: "text", text: "done" }], structuredContent: { ok: true } };
      },
    },
  });
  const result = await dispatcher.call("execute_action", { action_id: "desk.status" }, "cli", { owner: "o", queued: null, grant: null, signal: "s" });
  assert.equal(result.structuredContent.ok, true);
  assert.deepEqual(seen, [["execute_action", { action_id: "desk.status" }, "cli", { owner: "o", queued: null, grant: null, signal: "s" }]]);
});
