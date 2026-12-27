// Stream and protocol helpers for ChatBrain (chat.js): SSE data, streamed tool-call accumulation,
// usage totals, retry delays, network causes and thought tags (OpenAI-compatible and Anthropic relay
// responses). Kept apart from the brain so provider selection and turn orchestration stay readable.

// Token use of one response, from the usage object of the OpenAI format and its common variants:
// cached prompt tokens as prompt_tokens_details.cached_tokens (OpenAI, Gemini, Doubao) or
// prompt_cache_hit_tokens (DeepSeek); reasoning as completion_tokens_details.reasoning_tokens.
// A response without usage counts as one request with unknown tokens (reported 0).
export function readUsage(u) {
  const n = (v) => (Number.isFinite(v) && v > 0 ? v : 0);
  return {
    requests: 1, reported: u ? 1 : 0,
    input: n(u?.prompt_tokens),
    cached: n(u?.prompt_tokens_details?.cached_tokens ?? u?.prompt_cache_hit_tokens),
    output: n(u?.completion_tokens),
    reasoning: n(u?.completion_tokens_details?.reasoning_tokens),
    image: n(u?.prompt_tokens_details?.image_tokens),
  };
}

export const emptyUsage = () => ({ requests: 0, reported: 0, input: 0, cached: 0, output: 0, reasoning: 0, image: 0, bytes: 0 });

export function addUsage(sum, u) {
  for (const k of Object.keys(emptyUsage())) sum[k] = (sum[k] ?? 0) + (u?.[k] ?? 0);
  return sum;
}

// "fetch failed" hides the reason in e.cause (undici): its code, else its message.
export function netCause(e) {
  const c = e?.cause;
  const code = c?.code ?? c?.errors?.[0]?.code;
  return code ? `${code}${c.message && !c.message.includes(code) ? `: ${c.message}` : ""}` : c?.message ?? e?.message ?? String(e);
}

export function retryDelay(header, body, attempt) {
  const s = Number(header) || Number(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(body)?.[1]);
  return Math.min(30000, s ? Math.ceil(s * 1000) : 2000 * 2 ** attempt);
}

// Gemma on Google's gateway wraps its thinking in <thought> tags inside content; the flagged
// thought deltas never reach text, but the closing tag can arrive in a plain delta.
export function stripThought(text) {
  return text.replace(/<thought>[\s\S]*?<\/thought>/g, "").replace(/<\/?thought>/g, "").trim();
}

// SSE `data:` payloads from a fetch body.
export async function* sseData(body) {
  const decoder = new TextDecoder();
  let buf = "";
  for await (const chunk of body) {
    buf += decoder.decode(chunk, { stream: true });
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line.startsWith("data:")) yield line.slice(5).trim();
    }
  }
  if (buf.trim().startsWith("data:")) yield buf.trim().slice(5).trim();
}

// Merges streamed tool-call fragments by index and emits each call once, as soon as complete.
export class ToolCallAccumulator {
  constructor(onComplete) {
    this.onComplete = onComplete;
    this.calls = [];
    this.emitted = new Set();
  }

  add(frag) {
    const i = frag.index ?? this.calls.length;
    for (let k = 0; k < i; k++) this.emit(k); // a later index means earlier calls are done
    const c = (this.calls[i] ??= { id: "", type: "function", function: { name: "", arguments: "" } });
    if (frag.id) c.id = frag.id;
    if (frag.extra_content) c.extra_content = frag.extra_content; // e.g. Gemini thought_signature
    if (frag.function?.name) c.function.name += frag.function.name;
    if (frag.function?.arguments) c.function.arguments += frag.function.arguments;
    if (complete(c)) this.emit(i);
  }

  emit(i) {
    const c = this.calls[i];
    if (!c || this.emitted.has(i)) return;
    this.emitted.add(i);
    c.id ||= `call_${i}_${Date.now().toString(36)}`;
    c.function.arguments = repairArgs(c.function.arguments);
    this.onComplete?.(c, i);
  }

  finish() {
    this.calls.forEach((_, i) => this.emit(i));
  }
}

// Doubao Seed models write a point as its own "x y" pair inside the x field ({"x": 169 18}),
// with thinking on or off (Ark doubao-seed-2-1-pro-260915, 2026-12-20). Such arguments are not JSON;
// read as {"x": 169, "y": 18} they are. Anything else that does not parse is left as it is.
export function repairArgs(a) {
  try { JSON.parse(a || "{}"); return a; } catch {}
  const fixed = String(a).replace(/"(x|x1|x2)"\s*:\s*(-?\d+(?:\.\d+)?)[\s,]+(-?\d+(?:\.\d+)?)(?=\s*[,}])/g,
    (_, k, x, y) => `"${k}": ${x}, "${k.replace("x", "y")}": ${y}`);
  try { JSON.parse(fixed); return fixed; } catch { return a; }
}

function complete(c) {
  const a = c.function.arguments.trim();
  if (!c.function.name || !a.endsWith("}")) return false;
  try { return typeof JSON.parse(a) === "object"; } catch { return false; }
}

// Thought parts flagged under any vendor key of extra_content: Google's own API uses
// extra_content.google.thought, some gateways rename that key to "mars".
export const isThought = (x) => !!x && typeof x === "object" && Object.values(x).some((v) => !!v?.thought);
