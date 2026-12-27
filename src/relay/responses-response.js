// OpenAI Responses API response -> OpenAI Chat Completions response, whole or streamed (SSE), so the
// planner, vision provider and connection test read a Responses relay like an OpenAI one.

export function usageOf(u) {
  if (!u) return undefined;
  const input = u.input_tokens ?? u.prompt_tokens ?? 0;
  const output = u.output_tokens ?? u.completion_tokens ?? 0;
  return {
    prompt_tokens: input, completion_tokens: output, total_tokens: u.total_tokens ?? input + output,
    ...(u.input_tokens_details?.cached_tokens != null && { prompt_tokens_details: { cached_tokens: u.input_tokens_details.cached_tokens } }),
  };
}

const msgText = (content) => (typeof content === "string" ? content
  : (content ?? []).filter((p) => p?.type === "output_text" || p?.type === "text").map((p) => p.text ?? "").join(""));

/** A whole Responses object as a chat.completion object. */
export function fromResponses(res, model) {
  if (res?.error) throw new Error(`responses error: ${res.error.message ?? JSON.stringify(res.error)}`.slice(0, 300));
  if (res?.status === "failed") throw new Error("responses error: status failed");
  const text = [];
  const calls = [];
  for (const item of res?.output ?? []) {
    if (item?.type === "message") {
      const t = msgText(item.content);
      if (t) text.push(t);
    } else if (item?.type === "function_call") {
      const args = typeof item.arguments === "string" ? item.arguments : JSON.stringify(item.arguments ?? {});
      calls.push({ id: item.call_id || item.id || `call_${calls.length}`, type: "function", function: { name: item.name ?? "", arguments: args || "{}" } });
    }
  }
  const reason = res?.incomplete_details?.reason === "max_output_tokens" ? "length" : calls.length ? "tool_calls" : "stop";
  const message = { role: "assistant", content: text.join("") };
  if (calls.length) message.tool_calls = calls;
  const usage = usageOf(res?.usage);
  return {
    id: res?.id ?? "", object: "chat.completion", model: res?.model ?? model,
    choices: [{ index: 0, message, finish_reason: reason }], ...(usage && { usage }),
  };
}

// Responses SSE events -> chat.completion.chunk objects. Tool calls are numbered 0, 1, 2... in the
// order function_call items appear (output_index may skip reasoning items, so it is only a lookup key).
export class ResponsesStreamMapper {
  constructor(model = "") {
    this.id = "";
    this.model = model;
    this.tools = new Map(); // output_index (or item_id) -> { index, args, named }
    this.sawTool = false;
    this.completed = false;
  }

  keyOf(ev) { return ev.output_index ?? ev.item_id ?? "0"; }

  chunk(delta, finish = null, usage) {
    return { id: this.id, object: "chat.completion.chunk", model: this.model, choices: [{ index: 0, delta, finish_reason: finish }], ...(usage && { usage }) };
  }

  toolOf(ev, create = false) {
    const k = this.keyOf(ev);
    if (!this.tools.has(k) && create) {
      this.tools.set(k, { index: this.tools.size, args: "", named: false, id: ev.item_id ?? `call_${k}` });
      this.sawTool = true;
    }
    return this.tools.get(k);
  }

  map(ev) {
    switch (ev?.type) {
      case "response.created":
      case "response.in_progress":
        this.id = ev.response?.id || this.id;
        this.model = ev.response?.model || this.model;
        return ev.type === "response.created" ? [this.chunk({ role: "assistant", content: "" })] : [];
      case "response.output_item.added": {
        const item = ev.item ?? {};
        if (item.type !== "function_call") {
          if (item.type === "message" && ev.output_index !== undefined) this.model ||= item.model ?? "";
          return [];
        }
        const t = this.toolOf(ev, true);
        t.named = true;
        t.id = item.call_id || item.id || t.id;
        const initial = typeof item.arguments === "string" ? item.arguments : "";
        t.args += initial;
        return [this.chunk({ tool_calls: [{ index: t.index, id: t.id, type: "function", function: { name: item.name ?? "", arguments: initial } }] })];
      }
      case "response.output_item.done": {
        const item = ev.item ?? {};
        if (item.type !== "function_call") return [];
        const t = this.toolOf(ev, true);
        t.id = item.call_id || item.id || t.id;
        // Only emit a name/argument delta here when an added event never supplied them.
        if (t.named) return [];
        t.named = true;
        return [this.chunk({ tool_calls: [{ index: t.index, id: t.id, type: "function", function: { name: item.name ?? "", arguments: "" } }] })];
      }
      case "response.output_text.delta":
        return ev.delta ? [this.chunk({ content: ev.delta })] : [];
      case "response.reasoning_text.delta":
      case "response.reasoning_summary_text.delta":
        return ev.delta ? [this.chunk({ reasoning_content: ev.delta })] : [];
      case "response.function_call_arguments.delta": {
        const t = this.toolOf(ev, true);
        if (!ev.delta) return [];
        t.args += ev.delta;
        return [this.chunk({ tool_calls: [{ index: t.index, function: { arguments: ev.delta } }] })];
      }
      case "response.function_call_arguments.done": {
        // Some gateways send only .done without deltas; never repeat arguments already streamed.
        const t = this.toolOf(ev, true);
        const full = typeof ev.arguments === "string" ? ev.arguments : "";
        if (!t.args && full) {
          t.args = full;
          return [this.chunk({ tool_calls: [{ index: t.index, function: { arguments: full } }] })];
        }
        return [];
      }
      case "response.completed":
      case "response.done": {
        if (this.completed) return [];
        this.completed = true;
        const r = ev.response ?? {};
        this.id ||= r.id ?? "";
        this.model ||= r.model ?? "";
        const reason = r.incomplete_details?.reason === "max_output_tokens" ? "length" : this.sawTool ? "tool_calls" : "stop";
        return [this.chunk({}, reason, usageOf(r.usage))];
      }
      case "response.failed":
        throw new Error(`responses stream failed: ${ev.response?.error?.message ?? ev.error?.message ?? "unknown error"}`.slice(0, 300));
      case "error":
        throw new Error(`responses stream error: ${ev.message ?? ev.error?.message ?? "unknown error"}`.slice(0, 300));
      default:
        return [];
    }
  }
}

/** A Responses SSE body (async iterable of bytes) as OpenAI SSE bytes, ending with data: [DONE]. */
export function streamResponsesToOpenAI(body, model = "") {
  const enc = new TextEncoder();
  const mapper = new ResponsesStreamMapper(model);
  const iter = (async function* () {
    const dec = new TextDecoder();
    let buf = "";
    let doneSent = false;
    const finish = () => { if (!doneSent) { doneSent = true; return enc.encode("data: [DONE]\n\n"); } return null; };
    for await (const chunk of body) {
      buf += dec.decode(chunk, { stream: true });
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (data === "[DONE]") { const d = finish(); if (d) yield d; return; }
        let ev;
        try { ev = JSON.parse(data); } catch { continue; }
        for (const c of mapper.map(ev)) yield enc.encode(`data: ${JSON.stringify(c)}\n\n`);
        if (mapper.completed) { const d = finish(); if (d) yield d; return; }
      }
    }
    const d = finish();
    if (d) yield d;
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
