// OpenAI Chat Completions request -> Gemini generateContent / streamGenerateContent request, for
// providers with format "gemini" (Google AI Studio /v1beta or a Gemini-native gateway). System prompts
// become systemInstruction, tool calls become functionCall / functionResponse parts, and thought
// signatures round-trip through extra_content.google so Gemini thinking models accept tool turns.

const textOf = (content) => (typeof content === "string" ? content
  : Array.isArray(content) ? content.filter((c) => c?.type === "text").map((c) => c.text).join("\n") : String(content ?? ""));

const SCHEMA_KEYS = new Set(["type", "format", "description", "nullable", "enum", "properties", "required", "items", "anyOf", "minimum", "maximum", "minItems", "maxItems"]);

function cleanSchema(s) {
  if (!s || typeof s !== "object" || Array.isArray(s)) return undefined;
  const out = {};
  for (const [k, v] of Object.entries(s)) {
    if (!SCHEMA_KEYS.has(k)) continue;
    if (k === "properties" && v && typeof v === "object") {
      out.properties = {};
      for (const [pk, pv] of Object.entries(v)) { const c = cleanSchema(pv); if (c) out.properties[pk] = c; }
    } else if (k === "items") {
      const c = cleanSchema(v); if (c) out.items = c;
    } else if (k === "anyOf" && Array.isArray(v)) {
      out.anyOf = v.map(cleanSchema).filter(Boolean);
    } else out[k] = v;
  }
  return out;
}

function userParts(content) {
  if (typeof content === "string") return content ? [{ text: content }] : [];
  if (!Array.isArray(content)) return content == null ? [] : [{ text: String(content) }];
  const out = [];
  for (const c of content) {
    if (c?.type === "text" && c.text) out.push({ text: c.text });
    else if (c?.type === "image_url") {
      const url = String(c.image_url?.url ?? c.image_url ?? "");
      const m = /^data:([^;,]+);base64,(.*)$/s.exec(url);
      if (m) out.push({ inlineData: { mimeType: m[1], data: m[2] } });
      else if (url) out.push({ fileData: { mimeType: "image/png", fileUri: url } });
    }
  }
  return out;
}

function parseArgs(s) {
  if (s && typeof s === "object" && !Array.isArray(s)) return s;
  try { const v = JSON.parse(s || "{}"); return v && typeof v === "object" && !Array.isArray(v) ? v : { value: v }; } catch { return {}; }
}

function toolConfig(choice) {
  if (choice == null) return undefined;
  let mode = "AUTO";
  const allowed = [];
  if (choice === "none") mode = "NONE";
  else if (choice === "required" || choice === "any") mode = "ANY";
  else if (typeof choice === "object") {
    const name = choice?.function?.name ?? choice?.name;
    if (name) { mode = "ANY"; allowed.push(name); }
  }
  return { functionCallingConfig: { mode, ...(allowed.length && { allowedFunctionNames: allowed }) } };
}

/** The Gemini generateContent body for an OpenAI Chat Completions body. */
export function toGemini(body) {
  const system = [];
  const contents = [];
  const callNames = new Map(); // tool_call_id -> function name, for functionResponse parts

  const pushUser = (parts) => {
    if (!parts.length) return;
    const last = contents[contents.length - 1];
    if (last?.role === "user") last.parts.push(...parts);
    else contents.push({ role: "user", parts: [...parts] });
  };

  for (const m of body.messages ?? []) {
    if (m.role === "system" || m.role === "developer") {
      const t = textOf(m.content);
      if (t) system.push(t);
    } else if (m.role === "tool") {
      const name = callNames.get(m.tool_call_id) ?? m.name ?? "tool";
      pushUser([{ functionResponse: { name, response: { result: textOf(m.content) } } }]);
    } else if (m.role === "assistant") {
      const parts = [];
      for (const c of m.content ? (Array.isArray(m.content) ? m.content : [{ type: "text", text: String(m.content) }]) : []) {
        if (c?.type === "text" && c.text) parts.push({ text: c.text });
      }
      for (const tc of m.tool_calls ?? []) {
        if (tc.id && tc.function?.name) callNames.set(tc.id, tc.function.name);
        const part = { functionCall: { name: tc.function?.name ?? "", args: parseArgs(tc.function?.arguments) } };
        const sig = tc.extra_content?.google?.thought_signature ?? tc.thoughtSignature;
        if (sig) part.thoughtSignature = sig;
        parts.push(part);
      }
      if (parts.length) contents.push({ role: "model", parts });
    } else {
      pushUser(userParts(m.content));
    }
  }
  if (!contents.length) contents.push({ role: "user", parts: [{ text: "(continue)" }] });

  const out = { contents };
  if (system.length) out.systemInstruction = { parts: [{ text: system.join("\n\n") }] };

  const generationConfig = {};
  const maxTokens = body.max_tokens ?? body.max_completion_tokens;
  if (maxTokens !== undefined) generationConfig.maxOutputTokens = maxTokens;
  if (body.temperature !== undefined) generationConfig.temperature = body.temperature;
  if (body.top_p !== undefined) generationConfig.topP = body.top_p;
  if (Object.keys(generationConfig).length) out.generationConfig = generationConfig;

  const decls = (body.tools ?? []).map((t) => t.function ?? t).filter((fn) => fn?.name).map((fn) => ({
    name: fn.name,
    ...(fn.description !== undefined && { description: fn.description }),
    ...(cleanSchema(fn.parameters) && { parameters: cleanSchema(fn.parameters) }),
  }));
  if (decls.length) {
    out.tools = [{ functionDeclarations: decls }];
    const tc = toolConfig(body.tool_choice);
    if (tc) out.toolConfig = tc;
  }
  return out;
}
