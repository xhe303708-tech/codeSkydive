// Wire conversions for OpenAI Responses and Gemini (src/relay/responses-*.js, gemini-*.js, transport.js).
import test from "node:test";
import assert from "node:assert/strict";
import { toResponses } from "../src/relay/responses-request.js";
import { fromResponses, streamResponsesToOpenAI } from "../src/relay/responses-response.js";
import { toGemini } from "../src/relay/gemini-request.js";
import { fromGemini, streamGeminiToOpenAI } from "../src/relay/gemini-response.js";
import { postChat, modelIds, chatUrl, modelsUrl, headersFor } from "../src/relay/transport.js";

async function collectText(stream) {
  const dec = new TextDecoder();
  let out = "";
  for await (const c of stream) out += dec.decode(c, { stream: true });
  return out;
}

function sseOf(events) {
  const text = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") + "data: [DONE]\n\n";
  const bytes = new TextEncoder().encode(text);
  return new Blob([bytes]).stream();
}

test("toResponses maps instructions, images, function calls, outputs and tools", () => {
  const body = {
    model: "gpt-4o", stream: true, max_tokens: 50, tool_choice: { type: "function", function: { name: "click" } },
    messages: [
      { role: "system", content: "You are a helper" },
      { role: "user", content: [{ type: "image_url", image_url: { url: "data:image/png;base64,AAA" } }, { type: "text", text: "Where?" }] },
      { role: "assistant", content: "Looking", tool_calls: [{ id: "call_1", type: "function", function: { name: "click", arguments: '{"x":1}' } }] },
      { role: "tool", tool_call_id: "call_1", content: "done" },
    ],
    tools: [{ type: "function", function: { name: "click", description: "Click", parameters: { type: "object" } } }],
  };
  const r = toResponses(body);
  assert.equal(r.instructions, "You are a helper");
  assert.equal(r.max_output_tokens, 50);
  assert.equal(r.model, "gpt-4o");
  assert.deepEqual(r.input[0], { role: "user", content: [{ type: "input_image", image_url: "data:image/png;base64,AAA" }, { type: "input_text", text: "Where?" }] });
  assert.deepEqual(r.input[1], { role: "assistant", content: "Looking" });
  assert.deepEqual(r.input[2], { type: "function_call", call_id: "call_1", name: "click", arguments: '{"x":1}' });
  assert.deepEqual(r.input[3], { type: "function_call_output", call_id: "call_1", output: "done" });
  assert.deepEqual(r.tools, [{ type: "function", name: "click", description: "Click", parameters: { type: "object" } }]);
  assert.deepEqual(r.tool_choice, { type: "function", name: "click" });
});

test("Responses non-stream and stream map to OpenAI tool calls with continuous indices", async () => {
  const whole = fromResponses({
    id: "resp_1", model: "gpt-4o", status: "completed",
    output: [
      { type: "reasoning", summary: [] },
      { type: "message", content: [{ type: "output_text", text: "Hello" }] },
      { type: "function_call", call_id: "c1", name: "click", arguments: '{"x":10,"y":20}' },
    ],
    usage: { input_tokens: 12, output_tokens: 7, total_tokens: 19 },
  });
  assert.equal(whole.choices[0].message.content, "Hello");
  assert.deepEqual(whole.choices[0].message.tool_calls[0], { id: "c1", type: "function", function: { name: "click", arguments: '{"x":10,"y":20}' } });
  assert.equal(whole.choices[0].finish_reason, "tool_calls");
  assert.deepEqual(whole.usage.prompt_tokens, 12);

  const events = [
    { type: "response.created", response: { id: "resp_2", model: "gpt-4o" } },
    { type: "response.output_item.added", output_index: 1, item: { type: "function_call", id: "item_1", call_id: "c1", name: "click", arguments: "" } },
    { type: "response.function_call_arguments.delta", output_index: 1, item_id: "item_1", delta: '{"x":10,' },
    { type: "response.function_call_arguments.done", output_index: 1, item_id: "item_1", arguments: '{"x":10,"y":20}' },
    { type: "response.function_call_arguments.delta", output_index: 1, item_id: "item_1", delta: '"y":20}' },
    { type: "response.output_item.added", output_index: 2, item: { type: "function_call", call_id: "c2", name: "done", arguments: "{}" } },
    { type: "response.completed", response: { id: "resp_2", model: "gpt-4o", status: "completed", usage: { input_tokens: 5, output_tokens: 9 } } },
  ];
  const raw = await collectText(streamResponsesToOpenAI(sseOf(events)));
  assert.ok(raw.trim().endsWith("data: [DONE]"));
  const chunks = raw.split("\n").filter((l) => l.startsWith("data: ") && l !== "data: [DONE]").map((l) => JSON.parse(l.slice(6)));
  const calls = new Map();
  for (const c of chunks) for (const t of c.choices[0].delta.tool_calls ?? []) {
    const cur = calls.get(t.index) ?? { id: "", name: "", args: "" };
    if (t.id) cur.id = t.id;
    if (t.function?.name) cur.name += t.function.name;
    if (t.function?.arguments) cur.args += t.function.arguments;
    calls.set(t.index, cur);
  }
  assert.equal(calls.size, 2);
  assert.deepEqual(calls.get(0), { id: "c1", name: "click", args: '{"x":10,"y":20}' });
  assert.equal(calls.get(1).name, "done");
  assert.equal(chunks.at(-1).choices[0].finish_reason, "tool_calls");
});

test("toGemini builds systemInstruction, inlineData, functionCall/functionResponse and cleans schemas", () => {
  const body = {
    model: "gemini-3-flash", max_tokens: 100,
    messages: [
      { role: "system", content: "Be brief" },
      { role: "user", content: [{ type: "text", text: "Click it" }, { type: "image_url", image_url: { url: "data:image/png;base64,QQQ" } }] },
      { role: "assistant", content: "", tool_calls: [{ id: "call_1", type: "function", function: { name: "click", arguments: '{"x":5}' }, extra_content: { google: { thought_signature: "sig123" } } }] },
      { role: "tool", tool_call_id: "call_1", content: "ok" },
    ],
    tools: [{ type: "function", function: { name: "click", parameters: { $schema: "http://json-schema.org/draft-07/schema#", type: "object", additionalProperties: false, properties: { x: { type: "number" } } } } }],
    tool_choice: "required",
  };
  const g = toGemini(body);
  assert.deepEqual(g.systemInstruction, { parts: [{ text: "Be brief" }] });
  assert.deepEqual(g.contents[0].parts[1], { inlineData: { mimeType: "image/png", data: "QQQ" } });
  assert.equal(g.contents[1].role, "model");
  assert.deepEqual(g.contents[1].parts[0], { functionCall: { name: "click", args: { x: 5 } }, thoughtSignature: "sig123" });
  assert.equal(g.contents[2].role, "user");
  assert.deepEqual(g.contents[2].parts, [{ functionResponse: { name: "click", response: { result: "ok" } } }]);
  assert.deepEqual(g.tools[0].functionDeclarations[0].parameters, { type: "object", properties: { x: { type: "number" } } });
  assert.equal(g.toolConfig.functionCallingConfig.mode, "ANY");
  assert.equal(g.generationConfig.maxOutputTokens, 100);
});

test("Gemini whole and stream separate thought parts from visible text and coordinates", async () => {
  const whole = fromGemini({
    candidates: [{ content: { role: "model", parts: [{ thought: true, text: "reasoning [500, 500]" }, { text: '{"point_2d": [625, 417]}' }] }, finishReason: "STOP" }],
    usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 10, thoughtsTokenCount: 30, totalTokenCount: 140 },
  }, "gemini-3-flash");
  assert.equal(whole.choices[0].message.content, '{"point_2d": [625, 417]}');
  assert.equal(whole.choices[0].message.reasoning_content, "reasoning [500, 500]");
  assert.equal(whole.usage.completion_tokens, 40);

  const evs = [
    { candidates: [{ content: { role: "model", parts: [{ thought: true, text: "think..." }] } }] },
    { candidates: [{ content: { role: "model", parts: [{ text: '{"point_2d": ' }, { text: '[625, 417]}' }] } }] },
    { candidates: [{ content: { role: "model", parts: [{ functionCall: { name: "done", args: { ok: true } } }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 4, totalTokenCount: 14 } },
  ];
  const raw = await collectText(streamGeminiToOpenAI(sseOf(evs), "gemini-3-flash"));
  const chunks = raw.split("\n").filter((l) => l.startsWith("data: ") && l !== "data: [DONE]").map((l) => JSON.parse(l.slice(6)));
  const content = chunks.map((c) => c.choices[0].delta.content ?? "").join("");
  const thoughts = chunks.map((c) => c.choices[0].delta.reasoning_content ?? "").join("");
  assert.equal(content, '{"point_2d": [625, 417]}');
  assert.equal(thoughts, "think...");
  assert.ok(chunks.some((c) => c.choices[0].delta.tool_calls?.[0]?.function?.name === "done"));
  assert.equal(chunks.at(-1).usage.total_tokens, 14);
  assert.ok(raw.trim().endsWith("data: [DONE]"));
});

test("postChat routes four formats to their URLs, headers and response shapes", async () => {
  const seen = [];
  const fake = async (url, init) => {
    const body = JSON.parse(init.body);
    seen.push({ url: String(url), headers: init.headers, body });
    if (String(url).includes(":generateContent")) {
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "OK" }] }, finishReason: "STOP" }] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (String(url).endsWith("/responses")) {
      return new Response(JSON.stringify({ status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "OK" }] }] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (String(url).endsWith("/messages")) {
      return new Response(JSON.stringify({ content: [{ type: "text", text: "OK" }], stop_reason: "end_turn", usage: { input_tokens: 2, output_tokens: 2 } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: "OK" }, finish_reason: "stop" }] }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const reqBody = { model: "m1", messages: [{ role: "user", content: "hi" }], max_tokens: 8, stream: false };
  for (const format of ["openai", "responses", "anthropic", "gemini"]) {
    const r = await postChat({ baseUrl: "https://api.example.test/v1beta", format, model: "m1" }, reqBody, { key: "secret", fetch: fake });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).choices[0].message.content, "OK");
  }
  assert.equal(seen[0].url, "https://api.example.test/v1beta/chat/completions");
  assert.equal(seen[0].headers.authorization, "Bearer secret");
  assert.equal(seen[1].url, "https://api.example.test/v1beta/responses");
  assert.equal(seen[2].url, "https://api.example.test/v1beta/messages");
  assert.equal(seen[2].headers["x-api-key"], "secret");
  assert.equal(seen[3].url, "https://api.example.test/v1beta/models/m1:generateContent");
  assert.equal(seen[3].headers["x-goog-api-key"], "secret");
  assert.equal(chatUrl({ baseUrl: "https://api.example.test/v1beta", format: "gemini", model: "m1" }, { stream: true }), "https://api.example.test/v1beta/models/m1:streamGenerateContent?alt=sse");
  assert.equal(modelsUrl({ baseUrl: "https://api.example.test/v1beta", format: "gemini" }), "https://api.example.test/v1beta/models?pageSize=1000");
  assert.equal(headersFor({ format: "responses" }, "k").authorization, "Bearer k");
});

test("modelIds strips models/ prefix, skips non-generative Gemini models and dedupes", () => {
  const ids = modelIds({ models: [
    { name: "models/gemini-3-flash", supportedGenerationMethods: ["generateContent"] },
    { name: "models/text-embedding-004", supportedGenerationMethods: ["embedContent"] },
    { name: "models/gemini-3-flash", supportedGenerationMethods: ["generateContent"] },
    "plain-id",
  ] });
  assert.deepEqual(ids, ["gemini-3-flash", "plain-id"]);
  assert.deepEqual(modelIds({ data: [{ id: "a" }, { id: "a" }, { id: "b" }] }), ["a", "b"]);
});
