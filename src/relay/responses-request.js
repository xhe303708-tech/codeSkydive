// OpenAI Chat Completions request -> OpenAI Responses API request, for endpoints that speak the
// Responses wire (/responses) instead of /chat/completions. Written after the Responses mapping
// conventions in dsh's openai-responses route and Codex's wire_api = "responses"; original code here.

const textOf = (content) => (typeof content === "string" ? content
  : Array.isArray(content) ? content.filter((c) => c?.type === "text").map((c) => c.text).join("\n") : String(content ?? ""));

function userContent(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return String(content ?? "");
  const parts = [];
  for (const c of content) {
    if (c?.type === "text" && c.text) parts.push({ type: "input_text", text: c.text });
    else if (c?.type === "image_url") {
      const url = typeof c.image_url === "string" ? c.image_url : c.image_url?.url;
      if (url) parts.push({ type: "input_image", image_url: url });
    }
  }
  return parts.length ? parts : "";
}

function argsText(args) {
  if (typeof args === "string") return args || "{}";
  try { return JSON.stringify(args ?? {}); } catch { return "{}"; }
}

function toolChoice(choice) {
  if (choice == null) return undefined;
  if (typeof choice === "string") return ["auto", "none", "required"].includes(choice) ? choice : undefined;
  const name = choice?.function?.name ?? choice?.name;
  return choice?.type === "function" && name ? { type: "function", name } : undefined;
}

/** The Responses API body for an OpenAI Chat Completions body. */
export function toResponses(body) {
  const instructions = [];
  const input = [];
  for (const m of body.messages ?? []) {
    if (m.role === "system" || m.role === "developer") {
      const t = textOf(m.content);
      if (!t) continue;
      // Leading system text becomes top-level instructions; later system notes stay in the thread as system role.
      if (!input.length) instructions.push(t);
      else input.push({ role: "system", content: t });
    } else if (m.role === "tool") {
      input.push({ type: "function_call_output", call_id: m.tool_call_id ?? "", output: textOf(m.content) });
    } else if (m.role === "assistant") {
      const t = textOf(m.content);
      if (t) input.push({ role: "assistant", content: t });
      for (const c of m.tool_calls ?? []) {
        input.push({ type: "function_call", call_id: c.id ?? "", name: c.function?.name ?? "", arguments: argsText(c.function?.arguments) });
      }
    } else {
      input.push({ role: "user", content: userContent(m.content) });
    }
  }

  const out = { model: body.model, input, stream: !!body.stream, store: false };
  if (instructions.length) out.instructions = instructions.join("\n\n");
  const maxTokens = body.max_tokens ?? body.max_completion_tokens;
  if (maxTokens !== undefined) out.max_output_tokens = maxTokens;
  if (body.temperature !== undefined) out.temperature = body.temperature;
  if (body.top_p !== undefined) out.top_p = body.top_p;

  const tools = (body.tools ?? []).filter((t) => t?.type === "function" || t?.function?.name).map((t) => {
    const fn = t.function ?? t;
    return {
      type: "function", name: fn.name,
      ...(fn.description !== undefined && { description: fn.description }),
      ...(fn.parameters !== undefined && { parameters: fn.parameters }),
    };
  });
  if (tools.length) {
    out.tools = tools;
    const tc = toolChoice(body.tool_choice);
    if (tc !== undefined) out.tool_choice = tc;
  }
  return out;
}
