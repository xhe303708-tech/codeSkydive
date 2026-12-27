// Model catalog, split vision/planner model bindings, stream:false planner, four-format discovery and vision test.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChatBrain } from "../src/agent/chat.js";
import { loadConfig } from "../src/config.js";
import { plannerConfig } from "../src/agent/settings.js";
import { setProvider, useProvider, listProviders, removeProvider } from "../src/providers.js";
import { discoverProviderModels } from "../src/provider-models.js";
import { testProvider } from "../src/provider-test.js";
import { testSquarePng, testVisionProvider } from "../src/provider-vision-test.js";
import { imageSize } from "../src/vision/grounding.js";
import { providerOp } from "../src/provider-ops.js";

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), "skydive-cat-"));
  t.after(() => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* busy */ } });
  return dir;
}

function envFor(dir) {
  return { CODESKYDIVE_CONFIG: join(dir, "config.json"), CODESKYDIVE_STATE_DIR: join(dir, "state") };
}

test("model catalog and separate vision/planner models persist and reload cleanly", (t) => {
  const dir = tempDir(t), env = envFor(dir), file = env.CODESKYDIVE_CONFIG;
  writeFileSync(file, JSON.stringify({ providers: [{ name: "local-a", baseUrl: "http://127.0.0.1:8000/v1", model: "m-local" }], provider: "local-a" }));

  const saved = setProvider(file, {
    name: "relay1", base_url: "https://relay.example.com", model: "vl-a",
    models: ["vl-a", "text-b"], format: "responses", stream: false, convention: "pixels", api_key: "sk-secret-key-123456",
    use: true, for: "both", vision_model: "vl-a", planner_model: "text-b",
  }, { env });
  assert.equal(saved.added, true);
  assert.equal(saved.base_url, "https://relay.example.com/v1");
  assert.equal(saved.format, "responses");
  assert.deepEqual(saved.models, ["vl-a", "text-b"]);
  assert.equal(saved.stream, false);

  // Key is never written to config.json.
  const raw = readFileSync(file, "utf8");
  assert.ok(!raw.includes("sk-secret-key"));

  const l = listProviders(file, { env });
  assert.equal(l.vision, "relay1");
  assert.equal(l.planner, "relay1");
  assert.equal(l.vision_model, "vl-a");
  assert.equal(l.planner_model, "text-b");

  const cfg = loadConfig(env);
  assert.equal(cfg.provider.model, "vl-a"); // vision brain uses visionModel
  assert.equal(cfg.provider.stream, false);
  assert.equal(cfg.providers.find((p) => p.name === "relay1").model, "vl-a"); // default model stays vl-a
  assert.equal(plannerConfig(cfg.providers.find((p) => p.name === "relay1"), cfg.agent).model, "text-b");

  // Switching to another provider that does not list text-b drops the stale override.
  useProvider(file, { name: "local-a", for: "both" });
  const l2 = listProviders(file, { env });
  assert.equal(l2.vision_model, "m-local");
  assert.equal(l2.planner_model, "m-local");

  removeProvider(file, { name: "relay1" }, { env });
  assert.equal(listProviders(file, { env }).providers.some((p) => p.name === "relay1"), false);
});

test("ChatBrain honors stream:false and parses whole JSON tool calls once", async (t) => {
  let gotBody = null;
  const srv = http.createServer(async (req, res) => {
    let b = "";
    for await (const c of req) b += c;
    gotBody = JSON.parse(b);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      id: "chatcmpl-1", model: gotBody.model,
      choices: [{ index: 0, finish_reason: "tool_calls", message: { role: "assistant", content: "Clicking now", reasoning_content: "I should click", tool_calls: [{ id: "c1", type: "function", function: { name: "click", arguments: '{"x":12,"y":34}' } }] } }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    }));
  });
  await new Promise((ok) => srv.listen(0, "127.0.0.1", ok));
  t.after(() => srv.close());
  const port = srv.address().port;

  const brain = new ChatBrain({ name: "nonstream-relay", baseUrl: `http://127.0.0.1:${port}/v1`, model: "m1", stream: false, timeoutMs: 5000 });
  const gotCalls = [], texts = [], thoughts = [];
  const out = await brain.turn({
    messages: [{ role: "user", content: "click" }],
    tools: [{ type: "function", function: { name: "click", parameters: { type: "object" } } }],
    onToolCall: (tc) => gotCalls.push(tc), onText: (s) => texts.push(s), onThought: (s) => thoughts.push(s),
  });
  assert.equal(gotBody.stream, false);
  assert.equal(gotBody.stream_options, undefined);
  assert.equal(out.text, "Clicking now");
  assert.equal(out.finishReason, "tool_calls");
  assert.equal(out.toolCalls.length, 1);
  assert.equal(out.toolCalls[0].function.name, "click");
  assert.equal(JSON.parse(out.toolCalls[0].function.arguments).y, 34);
  assert.equal(gotCalls.length, 1);
  assert.deepEqual(texts, ["Clicking now"]);
  assert.deepEqual(thoughts, ["I should click"]);
});

test("discoverProviderModels handles responses, gemini x-goog-api-key and auto fallback", async () => {
  const calls = [];
  const fake = async (url, init) => {
    const u = String(url);
    calls.push({ u, headers: init.headers });
    if (u.includes("gemini.test")) {
      if (init.headers["x-goog-api-key"] !== "gk-123") return new Response("bad key", { status: 401 });
      return Response.json({ models: [{ name: "models/gemini-3-flash", supportedGenerationMethods: ["generateContent"] }, { name: "models/text-embedding", supportedGenerationMethods: ["embedContent"] }] });
    }
    if (u.endsWith("/v1/models")) return Response.json({ data: [{ id: "gpt-resp" }] });
    return new Response("no", { status: 404 });
  };
  const r1 = await discoverProviderModels({ baseUrl: "https://api.openai.test", apiKey: "k", format: "responses" }, { fetch: fake });
  assert.equal(r1.ok, true);
  assert.equal(r1.format, "responses");
  assert.deepEqual(r1.models, ["gpt-resp"]);
  assert.equal(calls.at(-1).headers.authorization, "Bearer k");

  const r2 = await discoverProviderModels({ baseUrl: "https://gemini.test/v1beta", apiKey: "gk-123", format: "gemini" }, { fetch: fake });
  assert.equal(r2.ok, true);
  assert.deepEqual(r2.models, ["gemini-3-flash"]);

  // Auto on a Gemini-only URL tries gemini first and succeeds with x-goog-api-key.
  const r3 = await discoverProviderModels({ baseUrl: "https://gemini.test/v1beta", apiKey: "gk-123", format: "auto" }, { fetch: fake });
  assert.equal(r3.ok, true);
  assert.equal(r3.format, "gemini");
});

test("testProvider works for gemini and providerOp routes vision_test over local HTTP", async (t) => {
  let visionReq = null;
  const srv = http.createServer(async (req, res) => {
    let b = "";
    for await (const c of req) b += c;
    if (req.url.includes(":generateContent")) {
      visionReq = JSON.parse(b);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"point_2d": [625, 625]}' }] }, finishReason: "STOP" }] }));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: "OK" }] }, finishReason: "STOP" }] }));
  });
  await new Promise((ok) => srv.listen(0, "127.0.0.1", ok));
  t.after(() => srv.close());
  const base = `http://127.0.0.1:${srv.address().port}/v1beta`;

  const r = await testProvider({ baseUrl: base, model: "gemini-3-flash", apiKey: "gk", format: "gemini" });
  assert.equal(r.ok, true);
  assert.equal(r.format, "gemini");

  const png = testSquarePng();
  assert.deepEqual(imageSize(png).width, 240);
  assert.deepEqual(imageSize(png).height, 160);

  // norm1000: target (150,100) on 240x160 -> [625, 625]. Model returns exactly that.
  const vt = await testVisionProvider({ baseUrl: base, model: "gemini-3-flash", apiKey: "gk", format: "gemini", convention: "norm1000", stream: false });
  assert.equal(vt.ok, true);
  assert.equal(vt.vision, true);
  assert.deepEqual(vt.point, [150, 100]);
  assert.equal(visionReq.systemInstruction.parts[0].text.length > 0, true);

  // providerOp exposes vision_test through the standard op router (offline fake config dir).
  const dir = mkdtempSync(join(tmpdir(), "skydive-op-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "config.json");
  writeFileSync(file, JSON.stringify({ providers: [{ name: "g1", baseUrl: base, model: "gemini-3-flash", format: "gemini" }], provider: "g1" }));
  const rt = { cfg: loadConfig({ CODESKYDIVE_CONFIG: file }) };
  const opRes = await providerOp(rt, "vision_test", { name: "g1", model: "gemini-3-flash", convention: "norm1000", stream: false });
  assert.equal(opRes.ok, true);
  assert.equal(opRes.vision, true);
});
