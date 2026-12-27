#!/usr/bin/env node
// Synthetic service-layer benchmark: no GUI, helper, model server or account required.
// It measures (1) parsing a large helper JSON-lines reply split across socket chunks,
// (2) the AX and output-mode payload opt-ins, and (3) a Runtime MCP `act` with and without the
// HUD step-resolution work that every direct MCP call pays in the app service.
// Run with `npm run bench:service`.
import { performance } from "node:perf_hooks";
import { compactState } from "../src/agent/compact-state.js";
import { NativeClient } from "../src/executor/native/client.js";
import { formatObserveResult } from "../src/mcp-output.js";
import { Runtime } from "../src/tools.js";

const OBSERVED = "17 button Description: 5, ID: Five";
const AX = `0 window Calculator\n\t${OBSERVED}`;
const WINDOW = { x: 100, y: 200, width: 400, height: 300 };
const SIZE = { width: 400, height: 300 };

function parser() {
  console.log("helper JSON-lines parser, 64 KiB socket chunks");
  for (const mb of [4, 8, 16]) {
    const png = "A".repeat(mb * 1024 * 1024);
    const line = `${JSON.stringify({ id: 1, ok: true, png })}\n`;
    const reader = new NativeClient({ path: "bench", log: () => {} });
    const t0 = performance.now();
    for (let i = 0; i < line.length; i += 64 * 1024) reader.data(line.slice(i, i + 64 * 1024));
    const ms = performance.now() - t0;
    console.log(`  ${String(mb).padStart(2)} MB reply line: ${ms.toFixed(1)} ms`);
  }
}

function history(rows) {
  const lines = ['Window: "Calculator", App: Calculator.', "0 standard window Calculator", "\t1 list ID: HistoryView"];
  let i = 2;
  for (let r = 0; r < rows; r++) {
    lines.push(`\t\t${i++} outline row`, `\t\t\t${i++} cell`, `\t\t\t\t${i++} text Help: ${r}×2, ID: InputRecord, Value: \u200e${r}\u200e×\u200e2`);
  }
  lines.push(`\t${i++} button Description: 7, ID: Seven`, `\t${i} button Equals`);
  return lines.join("\n");
}

function payload() {
  const raw = history(40);
  const compact = compactState(raw);
  console.log("observe payload estimate, no screenshot (40-row Calculator history)");
  console.log(`  AX text: ${raw.length} -> ${compact.length} chars (${Math.round(100 - (compact.length / raw.length) * 100)}% smaller)`);
  const rows = [
    ["compatible + raw AX", formatObserveResult({ app: "Calculator", text: raw, mode: "compatible" })],
    ["compatible + compact AX", formatObserveResult({ app: "Calculator", text: compact, mode: "compatible" })],
    ["compact output + compact AX", formatObserveResult({ app: "Calculator", text: compact, mode: "compact" })],
  ];
  for (const [name, result] of rows) console.log(`  ${name}: ${Buffer.byteLength(JSON.stringify(result), "utf8")} bytes`);
}

async function service() {
  const calls = { windowFrame: 0, elementCentre: 0, click: 0 };
  const x = {
    concurrent: false,
    async ax() { return AX; },
    async frame() { return Buffer.alloc(0); },
    async hash() { return "0"; },
    // No artificial delays: this measures the service's own CPU and round trips, not a fake
    // helper's latency. The lookup counts are the repeatable part.
    async windowFrame() { calls.windowFrame++; return WINDOW; },
    windows: new Map([["Calculator", WINDOW]]),
    lastSize() { return SIZE; },
    async elementCentre() { calls.elementCentre++; return { point: [150, 260], label: "5" }; },
    async click() { calls.click++; },
    async reset() {},
  };
  const cfg = {
    provider: { name: "bench", baseUrl: "http://127.0.0.1:1", model: "bench" },
    providers: [{ name: "bench", baseUrl: "http://127.0.0.1:1", model: "bench" }],
    pollMs: 1, mcpOutputMode: "compact", executor: { backend: "native" }, logDir: "",
  };
  const rt = new Runtime(cfg, { executor: x, vision: {}, log: () => {} });
  await rt.call("observe", { app: "Calculator" }, "bench");
  rt.latest.set("Calculator", AX);

  const run = async (hud, n) => {
    calls.windowFrame = 0; calls.elementCentre = 0; calls.click = 0;
    rt.onStep = hud ? () => {} : null;
    const t0 = performance.now();
    for (let i = 0; i < n; i++) await rt.call("act", { app: "Calculator", steps: [{ click: 17 }], state: "none" }, "bench");
    return { ms: (performance.now() - t0) / n, ...calls };
  };
  await run(false, 10); // warm the plan path
  await run(true, 10);
  const n = 1000;
  const plain = await run(false, n);
  const withHud = await run(true, n);
  console.log("Runtime act, element click 17 (service CPU and round trips only; no simulated helper latency)");
  console.log(`  without HUD resolution: ${plain.ms.toFixed(3)} ms/call, helper lookups/call: windowFrame ${(plain.windowFrame / n).toFixed(2)}, elementCentre ${(plain.elementCentre / n).toFixed(2)}`);
  console.log(`  with HUD resolution:    ${withHud.ms.toFixed(3)} ms/call, helper lookups/call: windowFrame ${(withHud.windowFrame / n).toFixed(2)}, elementCentre ${(withHud.elementCentre / n).toFixed(2)}`);
}

parser();
payload();
await service();
