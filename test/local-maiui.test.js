// MAI-UI grounding protocol: official plain-text answer in <answer> tags, norm1000 coordinates,
// text-first user message, no tools field. Tool-mode fallback parses tool_calls. Pure fake fetch.
import { test } from "node:test";
import assert from "node:assert/strict";
import { callLocalModel, parseGroundingAnswer, parseToolCalls } from "../src/local/index.js";

const GROUNDING = `<grounding_think>the Save button is mid screen</grounding_think>\n<answer>\n{"coordinate": [420, 360]}\n</answer>`;

function fakeFetch(message) {
  let captured = null;
  const fetchImpl = async (_url, opts) => {
    captured = JSON.parse(opts.body);
    return { ok: true, status: 200, json: async () => ({ choices: [{ message }] }) };
  };
  return { fetchImpl, get: () => captured };
}

test("grounding call sends the official protocol: no tools, text-first, norm1000 mapped to pixels", async () => {
  const { fetchImpl, get } = fakeFetch({ content: GROUNDING });
  const res = await callLocalModel({
    baseUrl: "http://127.0.0.1:8137", prompt: "the Save button",
    imageDataUrl: "data:image/png;base64,AAAA", origW: 1280, origH: 800, fetchImpl,
  });

  const body = get();
  assert.equal(body.tools, undefined);
  assert.equal(body.tool_choice, undefined);
  assert.equal(body.temperature, 0);
  assert.equal(body.max_tokens, 256);

  const system = body.messages[0];
  assert.equal(system.role, "system");
  assert.equal(system.content[0].type, "text");
  assert.match(system.content[0].text, /GUI grounding agent/);

  const user = body.messages[1];
  assert.equal(user.content[0].type, "text");
  assert.equal(user.content[1].type, "image_url");
  assert.equal(user.content[1].image_url.url, "data:image/png;base64,AAAA");

  assert.equal(res.convention, "norm1000");
  assert.deepEqual(res.pointNorm, [420, 360]);
  assert.deepEqual(res.point, { x: (420 / 1000) * 1280, y: (360 / 1000) * 800 });
});

test("parseGroundingAnswer reads <answer> JSON, bracket fallback, and last bracket when tag missing", () => {
  assert.deepEqual(parseGroundingAnswer(GROUNDING), { nx: 420, ny: 360 });

  const bracket = `<grounding_think>example [10, 20]</grounding_think>\n<answer>[800, 120]</answer>`;
  assert.deepEqual(parseGroundingAnswer(bracket), { nx: 800, ny: 120 });

  const missing = `<grounding_think>see [1, 2]</grounding_think> [500, 500]`;
  assert.deepEqual(parseGroundingAnswer(missing), { nx: 500, ny: 500 });

  assert.equal(parseGroundingAnswer("no bracket here"), null);
});

test("tool-mode fallback parses an OpenAI tool_calls message with a stringified arguments envelope", async () => {
  const message = {
    content: "",
    tool_calls: [{ function: { name: "click", arguments: '{"arguments": {"coordinate": [30, 40]}}' } }],
  };
  const { fetchImpl } = fakeFetch(message);
  const res = await callLocalModel({ baseUrl: "http://127.0.0.1:1", prompt: "x", mode: "tool", fetchImpl });
  assert.deepEqual(res.point, { x: 30, y: 40 });
  assert.equal(res.toolName, "click");
});

test("parseToolCalls reads a <tool_call> text block", () => {
  const out = parseToolCalls({ content: `<tool_call>{"name":"click","arguments":{"coordinate":[1,2]}}</tool_call>` });
  assert.equal(out.toolName, "click");
  assert.deepEqual(out.args.coordinate, [1, 2]);
});
