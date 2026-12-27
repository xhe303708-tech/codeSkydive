// Gemini generateContent response -> OpenAI Chat Completions response, whole or streamed (SSE).
// Thought parts (thought: true) go to reasoning_content, never into content, so a Gemini thinking
// model's reasoning never pollutes grounding coordinates or planner text.

const STOP = { STOP: "stop", MAX_TOKENS: "length", SAFETY: "content_filter", RECITATION: "content_filter", BLOCKLIST: "content_filter", PROHIBITED_CONTENT: "content_filter", SPII: "content_filter" };
const finishOf = (r) => (r ? STOP[r] ?? "stop" : "stop");

export function usageOf(u) {
  if (!u) return undefined;
  const input = u.promptTokenCount ?? 0;
  const output = (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0);
  return { prompt_tokens: input, completion_tokens: output, total_tokens: u.totalTokenCount ?? input + output };
}

const callFromPart = (part, id) => ({
  id: id || `call_gem_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
  type: "function",
  function: { name: part.functionCall?.name ?? "", arguments: JSON.stringify(part.functionCall?.args ?? {}) },
  ...(part.thoughtSignature && { extra_content: { google: { thought_signature: part.thoughtSignature } } }),
});

/** A whole GenerateContentResponse as a chat.completion object. */
export function fromGemini(res, model = "") {
  if (res?.error) throw new Error(`gemini error: ${res.error.message ?? JSON.stringify(res.error)}`.slice(0, 300));
  const cand = res?.candidates?.[0];
  if (!cand && res?.promptFeedback?.blockReason) {
    return {
      id: "", object: "chat.completion", model,
      choices: [{ index: 0, message: { role: "assistant", content: "" }, finish_reason: "content_filter" }],
      ...(usageOf(res.usageMetadata) && { usage: usageOf(res.usageMetadata) }),
    };
  }
  const text = [], thought = [], calls = [];
  for (const p of cand?.content?.parts ?? []) {
    if (p?.functionCall) calls.push(callFromPart(p));
    else if (typeof p?.text === "string" && p.text) { if (p.thought) thought.push(p.text); else text.push(p.text); }
  }
  const message = { role: "assistant", content: text.join("") };
  if (thought.length) message.reasoning_content = thought.join("");
  if (calls.length) message.tool_calls = calls;
  const usage = usageOf(res?.usageMetadata);
  return {
    id: "", object: "chat.completion", model,
    choices: [{ index: 0, message, finish_reason: calls.length ? "tool_calls" : finishOf(cand?.finishReason) }],
    ...(usage && { usage }),
  };
}

/** A Gemini SSE body (alt=sse, async iterable of bytes) as OpenAI SSE bytes, ending with data: [DONE]. */
export function streamGeminiToOpenAI(body, model = "") {
  const enc = new TextEncoder();
  const iter = (async function* () {
    const dec = new TextDecoder();
    let buf = "";
    let toolIndex = 0;
    let finish = "stop";
    let usage;

    const mapEvent = function* (ev) {
      if (ev?.error) throw new Error(`gemini stream error: ${ev.error.message ?? JSON.stringify(ev.error)}`.slice(0, 300));
      if (ev?.usageMetadata) usage = ev.usageMetadata;
      const cand = ev?.candidates?.[0];
      if (cand?.finishReason) finish = finishOf(cand.finishReason);
      for (const p of cand?.content?.parts ?? []) {
        if (p?.functionCall) {
          const tc = callFromPart(p);
          const delta = { tool_calls: [{ index: toolIndex++, id: tc.id, type: "function", function: tc.function }] };
          if (tc.extra_content) delta.tool_calls[0].extra_content = tc.extra_content;
          yield enc.encode(`data: ${JSON.stringify({ id: "", object: "chat.completion.chunk", model, choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`);
        } else if (typeof p?.text === "string" && p.text) {
          const delta = p.thought ? { reasoning_content: p.text } : { content: p.text };
          yield enc.encode(`data: ${JSON.stringify({ id: "", object: "chat.completion.chunk", model, choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`);
        }
      }
    };

    for await (const chunk of body) {
      buf += dec.decode(chunk, { stream: true });
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (!data || data === "[DONE]") continue;
        let ev;
        try { ev = JSON.parse(data); } catch { continue; }
        yield* mapEvent(ev);
      }
    }
    const tail = buf.trim();
    if (tail.startsWith("data:")) {
      try { yield* mapEvent(JSON.parse(tail.slice(5).trim())); } catch (e) { if (e instanceof SyntaxError) { /* ignore */ } else throw e; }
    }
    const last = { id: "", object: "chat.completion.chunk", model, choices: [{ index: 0, delta: {}, finish_reason: finish }], ...(usageOf(usage) && { usage: usageOf(usage) }) };
    yield enc.encode(`data: ${JSON.stringify(last)}\n\n`);
    yield enc.encode("data: [DONE]\n\n");
  })();
  return new ReadableStream({
    async pull(ctl) {
      try {
        const { value, done } = await iter.next();
        if (done) ctl.close(); else ctl.enqueue(value);
      } catch (e) { ctl.error(e); }
    },
    async cancel(reason) { await iter.return?.(reason); },
  });
}
