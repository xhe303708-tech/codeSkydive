// Model discovery (src/provider-models.js, providers.models): fetch the model names an endpoint
// lists with the current base URL, API key and format, without a chat request or saving.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { discoverProviderModels } from "../src/provider-models.js";
import { modelIds } from "../src/relay/transport.js";
import { providerOp } from "../src/provider-ops.js";
import { setProvider } from "../src/providers.js";
import { executeAction, searchActions } from "../src/discovery/index.js";
import { KEY, anthropicRelay, openaiRelay } from "./relay-fakes.js";

test("modelIds reads OpenAI, Anthropic and gateway listing shapes", () => {
  assert.deepEqual(modelIds({ data: [{ id: "a" }, { id: "b" }, { id: "a" }, { name: "nameless" }] }), ["a", "b"]);
  assert.deepEqual(modelIds({ models: { a: { id: "canonical" }, b: {}, meta: true } }), ["a", "b"]);
  assert.deepEqual(modelIds({ models: [{ id: "a" }, { name: "models/b" }] }), ["a", "b"]);
  assert.deepEqual(modelIds({}), []);
});

test("models: one GET, no chat request, no model needed, and the format answers", async () => {
  const oai = await openaiRelay();
  const ant = await anthropicRelay();
  try {
    const a = await discoverProviderModels({ baseUrl: oai.url, apiKey: KEY, format: "auto" });
    assert.equal(a.ok, true);
    assert.equal(a.format, "openai");
    assert.deepEqual(a.models, ["gpt-fake"]);
    assert.equal(a.models_total, 1);
    assert.deepEqual(oai.seen.map((x) => [x.method, x.url]), [["GET", "/v1/models"]]);
    assert.ok(!JSON.stringify(a).includes(KEY));

    const b = await discoverProviderModels({ baseUrl: ant.url, apiKey: KEY, format: "auto" });
    assert.equal(b.ok, true);
    assert.equal(b.format, "anthropic");
    assert.deepEqual(b.models, ["claude-fake", "claude-other"]);
    assert.ok(ant.seen.every((x) => x.method === "GET" && x.url === "/v1/models"), "no chat request");
    assert.ok(ant.seen.some((x) => x.headers.authorization === `Bearer ${KEY}`), "auto tried OpenAI first");
    assert.ok(ant.seen.some((x) => x.headers["x-api-key"] === KEY), "then Anthropic with its key header");
  } finally { await oai.close(); await ant.close(); }
});

test("models: an Anthropic bearer relay falls back to bearer, and errors never echo the key", async () => {
  const bearer = await anthropicRelay({ auth: "bearer" });
  try {
    const ok = await discoverProviderModels({ baseUrl: bearer.url, apiKey: KEY, format: "anthropic" });
    assert.equal(ok.ok, true);
    assert.equal(ok.auth, "bearer");
    assert.deepEqual(ok.models, ["claude-fake", "claude-other"]);
    const wrong = await discoverProviderModels({ baseUrl: bearer.url, apiKey: "sk-wrong-key-0000000000", format: "anthropic" });
    assert.equal(wrong.ok, false);
    assert.equal(wrong.status, 401);
    assert.match(wrong.hint, /key was refused/);
    assert.ok(!JSON.stringify(wrong).includes("sk-wrong-key-0000000000"));
    assert.ok(!JSON.stringify(ok).includes(KEY));
  } finally { await bearer.close(); }
});

test("models: a listing without a model list explains what to do", async () => {
  const srv = createServer((_req, res) => res.writeHead(404, { "content-type": "application/json" }).end('{"error":"no models"}'));
  await new Promise((ok) => srv.listen(0, "127.0.0.1", ok));
  try {
    const r = await discoverProviderModels({ baseUrl: `http://127.0.0.1:${srv.address().port}`, apiKey: KEY, format: "openai" });
    assert.equal(r.ok, false);
    assert.equal(r.status, 404);
    assert.match(r.hint, /model name by hand/);
    assert.ok(!JSON.stringify(r).includes(KEY));
  } finally { await new Promise((ok) => srv.close(ok)); }
});

test("providers.models uses a saved key and base URL, and the MCP action is discoverable", async () => {
  const oai = await openaiRelay();
  const dir = mkdtempSync(join(tmpdir(), "osd-provider-models-"));
  const file = join(dir, "config.json");
  const prev = process.env.CODESKYDIVE_KEYS_FILE;
  process.env.CODESKYDIVE_KEYS_FILE = join(dir, "keys.json");
  writeFileSync(file, JSON.stringify({ providers: [{ name: "local-qwen4", baseUrl: "http://127.0.0.1:9/v1", model: "qwen4" }], provider: "local-qwen4" }));
  const rt = { cfg: { file, providers: [{ name: "local-qwen4" }], provider: { name: "local-qwen4" } }, log: () => {} };
  try {
    setProvider(file, { name: "relay", base_url: oai.url, api_key: KEY, model: "gpt-fake" }, { env: process.env });
    const before = readFileSync(file, "utf8");
    const listed = await providerOp(rt, "models", { name: "relay" }, { deps: { env: process.env } });
    assert.deepEqual([listed.ok, listed.format, listed.name], [true, "openai", "relay"]);
    assert.deepEqual(listed.models, ["gpt-fake"]);
    assert.equal(readFileSync(file, "utf8"), before, "discovery saves nothing");
    const unsaved = await providerOp(rt, "models", { base_url: oai.url, api_key: KEY, format: "openai" });
    assert.equal(unsaved.ok, true);
    assert.match((await providerOp(rt, "models", {})).error, /give name, or base_url/);
    assert.match(searchActions({ query: "fetch models" }).content[0].text, /providers\.models/);
    const viaMcp = await executeAction(rt, { action_id: "providers.models", input: { base_url: oai.url, api_key: KEY } });
    assert.equal(viaMcp.structuredContent.ok, true);
    assert.deepEqual(viaMcp.structuredContent.models, ["gpt-fake"]);
    const denied = await executeAction(rt, { action_id: "providers.models", input: { base_url: oai.url, api_key: KEY } }, "c", { grant: { id: "t1", allowedApps: ["x"] } });
    assert.equal(denied.structuredContent.error, "token_scope_denied");
  } finally {
    if (prev === undefined) delete process.env.CODESKYDIVE_KEYS_FILE; else process.env.CODESKYDIVE_KEYS_FILE = prev;
    await oai.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
