import { test } from "node:test";
import assert from "node:assert/strict";
import { Engine } from "../src/engine.js";
import { stateFor } from "../src/state.js";
import { observeApp } from "../src/screentext.js";
import { Runtime, TOOLS } from "../src/tools.js";

// A Calculator-like history with many same-shape rows, Bidi marks and a keypad the compactor must keep.
function calcTree(rows = 30) {
  const lines = ['Window: "Calculator", App: Calculator.', "0 standard window Calculator", "\t1 list ID: HistoryView"];
  let i = 2;
  for (let r = 0; r < rows; r++) {
    lines.push(`\t\t${i++} outline row`, `\t\t\t${i++} cell`, `\t\t\t\t${i++} text Help: ${r}×2, ID: InputRecord, Value: \u200e${r}\u200e×\u200e2`);
  }
  lines.push(`\t${i} button Description: 7, ID: Seven`, `\t${i + 1} button Equals`);
  return lines.join("\n");
}

const SHOT = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 1, 0, 1, 0, 0, 0, 0]);

test("observe compact returns the compacted tree but keeps the raw AX for element resolution", async () => {
  const raw = calcTree();
  let frameOpts;
  const x = {
    ax: async () => raw,
    frame: async (_app, opts) => { frameOpts = opts; return SHOT; },
  };
  const res = await observeApp(x, { app: "Calculator", screenshot: true, compact: true, max_width: 1280 });
  assert.equal(res.ax, raw, "the service keeps the raw tree for names and indices");
  assert.ok(res.text.length < raw.length / 2);
  assert.match(res.text, /more rows like these/);
  assert.ok(!res.text.includes("\u200e"), "bidi marks are dropped");
  assert.deepEqual(frameOpts, { maxWidth: 1280, format: "jpeg" });
});

test("compact screenshot size and format also reach the OCR capture path", async () => {
  let opts;
  const x = {
    ax: async () => "0 window Game",
    screenText: async (_app, o) => {
      opts = o;
      return { png: SHOT, width: 1, height: 1, text: [{ text: "Play", x: 0, y: 0, width: 100, height: 20 }] };
    },
  };
  const res = await observeApp(x, { app: "Game", screenshot: true, compact: true, max_width: 1280 });
  assert.deepEqual(opts, { maxWidth: 1280, format: "jpeg" });
  assert.equal(res.png, SHOT);
});

test("stateFor compacts a full tree, honours none, and compacts a filtered state too", async () => {
  const raw = calcTree();
  const x = { ax: async () => raw };
  const full = await stateFor(x, "Calculator", "full", null, true);
  assert.match(full, /more rows like these/);
  assert.ok(full.length < raw.length / 2);
  assert.equal(await stateFor(x, "Calculator", "none", null, true), "");
  const filtered = await stateFor(x, "Calculator", "InputRecord|Equals", null, true);
  assert.match(filtered, /button Equals/);
  assert.ok(!filtered.includes("\u200e"), "bidi marks are dropped from filtered lines too");
});

test("Engine plan compacts its final AX state and requests a JPEG when compact", async () => {
  let frameOpts;
  const x = {
    ax: async () => calcTree(),
    async type() {},
    async frame(_app, opts) { frameOpts = opts; return SHOT; },
  };
  const res = await new Engine(x, null).plan({ app: "Calculator", steps: [{ type: "x" }], screenshot: true, compact: true, max_width: 640 });
  assert.equal(res.ok, true);
  assert.match(res.state, /more rows like these/);
  // Plan images are JPEG at quality 0.72 (Engine.plan): full-res PNGs stalled hosted vision turns.
  assert.deepEqual(frameOpts, { maxWidth: 640, format: "jpeg", quality: 0.72 });
});

test("compact defaults an MCP screenshot width to 1280 and keeps that coordinate space for later calls", () => {
  const cfg = { providers: [], pollMs: 1 };
  const rt = new Runtime(cfg, { executor: {}, vision: {}, log: () => {} });
  assert.equal(rt.keepWidth("observe", { app: "Calculator", compact: true }).max_width, 1280);
  assert.equal(rt.keepWidth("act", { app: "Calculator" }).max_width, 1280);
  assert.equal(rt.keepWidth("observe", { app: "Calculator", compact: true, max_width: 900 }).max_width, 900);
  assert.equal(rt.keepWidth("observe", { app: "Calculator" }).max_width, 900);
});

test("MCP observe compact flows through Runtime with a 1280 JPEG and compact text", async () => {
  let frameOpts;
  const x = {
    async ax() { return calcTree(); },
    async frame(_app, opts) { frameOpts = opts; return SHOT; },
    async reset() {},
  };
  const rt = new Runtime({ providers: [], pollMs: 1 }, { executor: x, vision: {}, log: () => {} });
  const res = await rt.call("observe", { app: "Calculator", screenshot: true, compact: true }, "bench");
  assert.deepEqual(frameOpts, { maxWidth: 1280, format: "jpeg" });
  assert.match(res.structuredContent.text, /more rows like these/);
  assert.equal(res.structuredContent.screenshot.mime_type, "image/jpeg");
  assert.ok(res.content.some((c) => c.type === "image" && c.mimeType === "image/jpeg"));
});

test("observe and act expose compact as an opt-in boolean", () => {
  for (const name of ["observe", "act"]) {
    const tool = TOOLS.find((t) => t.name === name);
    assert.equal(tool.inputSchema.properties.compact.type, "boolean");
    assert.match(tool.inputSchema.properties.compact.description, /Off by default/);
  }
});
