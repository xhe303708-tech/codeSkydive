// OpenAI-compatible client for the local MAI-UI-2B server (contract v2 section 6.7). The transport
// is injected so tests run against a port-0 fake endpoint; nothing here reaches a real network by
// itself.
//
// MAI-UI grounding protocol (official eval_server.py): the model answers plain text
// `<grounding_think>...</grounding_think>\n<answer>\n{"coordinate":[x,y]}\n</answer>`, and the
// coordinate is **norm1000 (0–1000 integers)** — never pixels. No `tools` / `tool_choice` field is
// sent. A `tool` mode is kept only as a fallback for custom third-party OpenAI-compatible endpoints.

const SYSTEM_PROMPT = [
  "You are a GUI grounding agent. ",
  "## Task",
  "Given a screenshot and the user's grounding instruction. Your task is to accurately locate a UI element based on the user's instructions.",
  "First, you should carefully examine the screenshot and analyze the user's instructions,  translate the user's instruction into a effective reasoning process, and then provide the final coordinate.",
  "## Output Format",
  "Return a json object with a reasoning process in <grounding_think></grounding_think> tags, a [x,y] format coordinate within <answer></answer> XML tags:",
  "<grounding_think>...</grounding_think>",
  "<answer>",
  '{"coordinate": [x,y]}',
  "</answer>",
  "## Input instruction",
].join("\n");

const CLICK_TOOL = {
  type: "function",
  function: {
    name: "click",
    description: "Click the single best-matching UI element at its center point.",
    parameters: {
      type: "object",
      required: ["coordinate"],
      properties: {
        coordinate: { type: "array", items: { type: "number" }, description: "[x, y] center pixel point" },
        bbox: { type: "array", items: { type: "number" }, description: "optional bounding box [x0,y0,x1,y1]" },
      },
    },
  },
};

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; };

/** Extract an `[x, y]` center point from flexible tool-call arguments. */
export function parseCoordinate(args) {
  if (!args) return null;
  const raw = args.coordinate ?? args.point ?? args.start_box ?? args.start_point ?? args.bbox ?? args;
  if (Array.isArray(raw)) {
    if (raw.length === 4) return { x: (num(raw[0]) + num(raw[2])) / 2, y: (num(raw[1]) + num(raw[3])) / 2 };
    if (raw.length >= 2) return { x: num(raw[0]), y: num(raw[1]) };
    return null;
  }
  if (typeof raw === "object") {
    const x = num(raw.x ?? raw[0]), y = num(raw.y ?? raw[1]);
    if (x == null || y == null) return null;
    return { x, y };
  }
  return null;
}

/** Strip ``` fences and parse a `<tool_call>` JSON block; null on any parse failure. */
export function parseToolBlock(text) {
  const block = /<tool_call>([\s\S]*?)<\/tool_call>/i.exec(text ?? "")?.[1];
  if (!block) return null;
  const cleaned = block.trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  try { return JSON.parse(cleaned); } catch { return null; }
}

function parseArgs(raw) {
  if (raw == null) return null;
  if (typeof raw === "string") { try { raw = JSON.parse(raw); } catch { return null; } }
  if (typeof raw !== "object") return null;
  // The envelope may carry the actual arguments under `arguments`, possibly double-encoded as a
  // JSON string; unwrap that layer too.
  let args = raw.arguments ?? raw;
  if (typeof args === "string") { try { args = JSON.parse(args); } catch { return null; } }
  return typeof args === "object" && args != null ? args : null;
}

/**
 * Read a tool call from a chat completion message: tool_calls first, then the text block.
 * Fallback mode only.
 */
export function parseToolCalls(message) {
  const tc = message?.tool_calls?.[0];
  if (tc) {
    return { toolName: tc.function?.name ?? "click", args: parseArgs(tc.function?.arguments),
      rawContent: message?.content ?? "" };
  }
  const parsed = parseToolBlock(message?.content ?? "");
  if (parsed) return { toolName: parsed.name ?? "click", args: parseArgs(parsed), rawContent: message?.content ?? "" };
  return { toolName: null, args: null, rawContent: message?.content ?? "" };
}

const BRACKET = /\[\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*\]/g;

/**
 * Parse a MAI-UI grounding answer: `<answer>…</answer>` JSON `coordinate` first; a bracket pair in
 * the answer block next; if the `<answer>` tag is missing, the LAST bracket pair in the whole text
 * (the `<grounding_think>` block may quote example brackets). Returns 0–1000 normalized values.
 */
export function parseGroundingAnswer(content) {
  const text = String(content ?? "");
  const answer = /<answer>([\s\S]*?)<\/answer>/i.exec(text)?.[1] ?? text;
  let coord = null;
  let parsed = null;
  try { parsed = JSON.parse(answer.trim()); } catch { parsed = null; }
  if (parsed) {
    coord = parsed.coordinate ?? parsed.point ?? parsed.bbox ?? parsed.box;
  }
  if (!Array.isArray(coord)) {
    const brackets = [...answer.matchAll(BRACKET)];
    const last = brackets[brackets.length - 1];
    if (last) coord = [Number(last[1]), Number(last[2])];
  }
  if (!Array.isArray(coord) || coord.length < 2) return null;
  const nx = Number(coord[0]), ny = Number(coord[1]);
  if (!Number.isFinite(nx) || !Number.isFinite(ny)) return null;
  return { nx, ny };
}

/**
 * Call the local server.
 * @param {object} o
 * @param {string} o.baseUrl
 * @param {string} [o.apiKey]
 * @param {string} [o.imageDataUrl]
 * @param {string} o.prompt
 * @param {string} [o.system]
 * @param {number} [o.origW]  width of the sent image; used to map norm1000 → absolute pixels.
 * @param {number} [o.origH]  height of the sent image; used to map norm1000 → absolute pixels.
 * @param {number} [o.maxTokens=256]
 * @param {number} [o.temperature=0]
 * @param {"grounding"|"tool"} [o.mode="grounding"]
 * @param {typeof fetch} [o.fetchImpl]
 */
export async function callLocalModel({ baseUrl, apiKey, imageDataUrl, prompt, system, origW, origH,
  maxTokens = 256, temperature = 0, mode = "grounding", fetchImpl = globalThis.fetch }) {
  const messages = [];
  const useTools = mode === "tool";

  if (useTools) {
    messages.push({ role: "system", content: system ?? "Return the best-matching UI element." });
  } else {
    messages.push({ role: "system", content: [{ type: "text", text: system ?? SYSTEM_PROMPT }] });
  }

  const userContent = [{ type: "text", text: `${prompt}\n` }];
  if (imageDataUrl) userContent.push({ type: "image_url", image_url: { url: imageDataUrl } });
  messages.push({ role: "user", content: userContent });

  const body = {
    model: "local-maiui-2b", temperature, max_tokens: maxTokens, top_p: 1.0, messages,
  };
  if (useTools) { body.tools = [CLICK_TOOL]; body.tool_choice = "auto"; }

  const res = await fetchImpl(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`local model HTTP ${res.status}`);
  const bodyJson = await res.json();
  const message = bodyJson.choices?.[0]?.message ?? {};

  if (useTools) {
    const { toolName, args, rawContent } = parseToolCalls(message);
    return { toolName, args, point: parseCoordinate(args), pointNorm: null, convention: null, raw: rawContent };
  }

  const parsed = parseGroundingAnswer(message.content ?? "");
  const pointNorm = parsed ? [parsed.nx, parsed.ny] : null;
  const point = parsed && origW && origH
    ? { x: (parsed.nx / 1000) * origW, y: (parsed.ny / 1000) * origH }
    : null;
  return {
    toolName: "click",
    args: parsed ? { coordinate: pointNorm } : null,
    point, pointNorm,
    convention: parsed ? "norm1000" : null,
    raw: message.content ?? "",
  };
}

/** Probe `/v1/models` for the model's multimodal type (qwen3_vl / Qwen3VLForConditionalGeneration). */
export async function describeModel({ baseUrl, apiKey, fetchImpl = globalThis.fetch }) {
  const res = await fetchImpl(`${baseUrl}/models`, {
    headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {},
  });
  if (!res.ok) throw new Error(`models probe HTTP ${res.status}`);
  const body = await res.json();
  const model = body.data?.[0] ?? body;
  const meta = model.meta ?? model;
  return {
    id: model.id ?? model.name,
    modelType: meta.model_type ?? null,
    architectures: meta.architectures ?? null,
    multimodal: Boolean(meta.model_type === "qwen3_vl" || /Qwen3VL/i.test(meta.architectures?.join?.(",") ?? "")),
  };
}
