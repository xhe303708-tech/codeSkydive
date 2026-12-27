import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeLLM, text, FakeExecutor } from "./fake-llm.js";
import { RunManager } from "../src/agent/runs.js";
import { agentRoute } from "../src/agent/http.js";
import { Engine } from "../src/engine.js";
import { toolsFor, toPlan } from "../src/agent/tools.js";
import { getAnnotations } from "../src/agent/annotations.js";

const post = (base, p, body) =>
  fetch(base + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

async function startService(llmUrl, { helperCall = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "osd-ann-http-"));
  const provider = { name: "fake", baseUrl: llmUrl, model: "m" };
  const x = new FakeExecutor();
  if (helperCall) x.client = { call: helperCall };
  const rt = { cfg: { provider, providers: [provider], agent: {}, logDir: dir }, run: (fn) => fn(), engine: new Engine(x, null, { pollMs: 20 }), log() {} };
  const runs = new RunManager(rt);
  const srv = createServer((req, res) => agentRoute(req, res, new URL(req.url, "http://h"), runs));
  await new Promise((ok) => srv.listen(0, "127.0.0.1", ok));
  const close = async () => {
    srv.closeAllConnections(); srv.close();
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
  };
  return { base: `http://127.0.0.1:${srv.address().port}`, runs, rt, close };
}

async function collectEvents(base, predicate, timeoutMs = 3000) {
  const res = await fetch(`${base}/events`);
  const events = [];
  const dec = new TextDecoder();
  let buf = "";
  const timer = setTimeout(() => { res.body.cancel().catch(() => {}); }, timeoutMs);
  try {
    for await (const chunk of res.body) {
      buf += dec.decode(chunk);
      for (const line of buf.split("\n")) if (line.startsWith("data: ")) events.push(JSON.parse(line.slice(6)));
      buf = buf.slice(buf.lastIndexOf("\n") + 1);
      if (predicate(events)) break;
    }
  } catch { /* cancelled after predicate/timeout */ } finally {
    clearTimeout(timer);
  }
  return events;
}

test("toolsFor gates annotate/clear tools by intent and toPlan maps them before app check", () => {
  const plain = toolsFor([{ role: "user", content: "帮我点击保存按钮" }], false, "win32").map((t) => t.function?.name ?? t.name);
  assert.ok(!plain.includes("annotate_screen") && !plain.includes("clear_annotations"), "ordinary click turn keeps compact tool list");

  const guide = toolsFor([{ role: "user", content: "指给我看图表类型在哪改" }], false, "win32").map((t) => t.function?.name ?? t.name);
  assert.ok(guide.includes("annotate_screen"), "guidance phrasing offers annotate_screen");

  const clear = toolsFor([{ role: "user", content: "把刚才画在屏幕上的箭头清除掉再打开计算器" }], false, "win32").map((t) => t.function?.name ?? t.name);
  assert.ok(clear.includes("clear_annotations"), "in-task clear request offers clear_annotations");

  assert.deepEqual(toPlan("annotate_screen", { kind: "note", text: "hi" }).annotate.kind, "note");
  assert.ok(toPlan("clear_annotations", { id: "ann-1" }).clearAnnotations);
});

test("HTTP annotations lifecycle: POST/GET, SSE upsert, zero-model voice clear via POST /agent, hover-X remove and stop release", async () => {
  let modelCalls = 0;
  const llm = await fakeLLM([[(req) => { modelCalls++; return text("unused"); }][0]]); // custom counter server below
  llm.close();

  // Use a tiny raw HTTP model endpoint that counts invocations and never gets called for clear-it.
  let llmHits = 0;
  const llmSrv = createServer((req, res) => {
    llmHits++;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "done" } }] }));
  });
  await new Promise((ok) => llmSrv.listen(0, "127.0.0.1", ok));
  const llmUrl = `http://127.0.0.1:${llmSrv.address().port}/v1`;

  const helperCalls = [];
  const { base, runs, close } = await startService(llmUrl, {
    helperCall: async (op, params, opts) => { helperCalls.push({ op, params, opts }); return { released: true }; },
  });
  try {
    // Live SSE listener first so we observe annotation & final events in real time.
    const ssePromise = collectEvents(base, (evs) => evs.some((e) => e.type === "final" && e.text?.includes("Cleared")), 4000);
    await new Promise((r) => setTimeout(r, 60)); // let /events subscription attach

    const addRes = await post(base, "/agent/annotations", { kind: "pointer", x: 640, y: 420, label: "Chart type" });
    assert.equal(addRes.status, 200);
    const added = (await addRes.json()).item;
    assert.equal(added.kind, "pointer");

    const addNote = await post(base, "/agent/annotations", { kind: "note", x: 680, y: 410, text: "Change chart type here" });
    assert.equal(addNote.status, 200);
    const noteItem = (await addNote.json()).item;

    const snap = await (await fetch(`${base}/agent/annotations`)).json();
    assert.equal(snap.items.length, 2, "GET /agent/annotations returns current snapshot");

    // Remove one by id (hover X path).
    const rmRes = await (await post(base, "/agent/annotations", { action: "remove", id: noteItem.id })).json();
    assert.equal(rmRes.cleared, 1);
    assert.equal((await (await fetch(`${base}/agent/annotations`)).json()).items.length, 1);

    // Voice/typed "clear it" starts a zero-model run via POST /agent.
    const clearResp = await post(base, "/agent", { instruction: "clear it" });
    assert.equal(clearResp.status, 200);
    const { run_id } = await clearResp.json();
    assert.ok(run_id);

    const events = await ssePromise;
    assert.ok(events.some((e) => e.type === "annotation" && e.op === "upsert" && e.item?.id === added.id), "SSE delivered annotation upsert");
    const fin = events.find((e) => e.type === "final" && e.run_id === run_id);
    assert.ok(fin && fin.ok === true, "POST /agent clear-it emits final SSE with matching run_id");
    assert.equal((await (await fetch(`${base}/agent/annotations`)).json()).items.length, 0, "screen annotations cleared");
    assert.equal(llmHits, 0, "clear-it fast path made ZERO model calls");

    // Chinese clear phrase with no annotations still succeeds cleanly with 0 model calls.
    const c2 = await (await post(base, "/agent", { instruction: "清除屏幕上的标记" })).json();
    assert.ok(c2.run_id && typeof c2.thread_id === "string");

    // /agent/stop triggers helper release_inputs with launch:false.
    const stopRes = await post(base, "/agent/stop", {});
    assert.ok(stopRes.status === 200 || stopRes.status === 404, `stop status ${stopRes.status}`);
    assert.ok(helperCalls.some((c) => c.op === "release_inputs" && c.opts?.launch === false), "stop called release_inputs(launch:false)");
    assert.ok(runs && getAnnotations(runs.rt).list().length === 0);
  } finally {
    await close();
    llmSrv.closeAllConnections();
    llmSrv.close();
  }
});
