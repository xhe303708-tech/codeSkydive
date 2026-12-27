// One way out to a model provider for the planner, the vision provider and the connection test: callers
// build an OpenAI Chat Completions body and read an OpenAI-shaped answer. A provider with format
// "anthropic" (Messages), "responses" (OpenAI Responses API) or "gemini" (Gemini generateContent) is
// converted on the way out and back; "openai" is Chat Completions, sent as built.
// docs/relay-providers.md. Formats: openai | responses | anthropic | gemini (auto is input-only).

import { toAnthropic } from "./anthropic-request.js";
import { fromMessage, streamToOpenAI } from "./anthropic-response.js";
import { toResponses } from "./responses-request.js";
import { fromResponses, streamResponsesToOpenAI } from "./responses-response.js";
import { toGemini } from "./gemini-request.js";
import { fromGemini, streamGeminiToOpenAI } from "./gemini-response.js";

export const FORMATS = ["openai", "responses", "anthropic", "gemini"];
export const ANTHROPIC_VERSION = "2023-06-01";

// Accepts our stored names plus the protocol ids dsh / llm-pi-ai write (openai-completions etc.).
export function canonicalFormat(f) {
  const s = String(f ?? "").trim();
  if (s === "openai-completions" || s === "chat-completions") return "openai";
  if (s === "openai-responses") return "responses";
  if (s === "anthropic-messages") return "anthropic";
  if (s === "google-generative-ai" || s === "gemini-api") return "gemini";
  return s;
}

export const formatOf = (p) => { const f = canonicalFormat(p?.format); return FORMATS.includes(f) ? f : "openai"; };
// Wire used for GET /models: OpenAI Chat Completions and Responses share the OpenAI model listing.
export const listWireOf = (format) => (canonicalFormat(format) === "gemini" ? "gemini" : canonicalFormat(format) === "anthropic" ? "anthropic" : "openai");

const base = (p) => String(p.baseUrl ?? "").replace(/\/+$/, "");

export const chatUrl = (p, body = {}) => {
  const fmt = formatOf(p);
  if (fmt === "anthropic") return `${base(p)}/messages`;
  if (fmt === "responses") return `${base(p)}/responses`;
  if (fmt === "gemini") {
    const model = String(body.model ?? p.model ?? "").replace(/^models\//, "");
    const action = body.stream === false ? "generateContent" : "streamGenerateContent";
    return `${base(p)}/models/${encodeURIComponent(model)}:${action}${action === "streamGenerateContent" ? "?alt=sse" : ""}`;
  }
  return `${base(p)}/chat/completions`;
};

export const modelsUrl = (p) => `${base(p)}/models${listWireOf(p?.format) === "gemini" ? "?pageSize=1000" : ""}`;

/**
 * Request headers. Anthropic relays take the key as x-api-key (or Authorization: Bearer with auth: "bearer"),
 * Gemini takes x-goog-api-key, and OpenAI Chat Completions and Responses take Authorization: Bearer.
 */
export function headersFor(p, key, { json = true } = {}) {
  const h = json ? { "content-type": "application/json" } : {};
  const fmt = formatOf(p);
  if (fmt === "anthropic") {
    h["anthropic-version"] = p.anthropicVersion ?? ANTHROPIC_VERSION;
    if (key) {
      if (p.auth === "bearer") h.authorization = `Bearer ${key}`;
      else h["x-api-key"] = key;
    }
  } else if (fmt === "gemini") {
    if (key) h["x-goog-api-key"] = key;
  } else if (key) h.authorization = `Bearer ${key}`;
  return h;
}

// Headers of the relay's answer worth keeping on the converted one (rate limits, request ids).
function keptHeaders(res, type) {
  const out = new Headers({ "content-type": type });
  res.headers?.forEach?.((v, k) => { if (/^(x-ratelimit-|anthropic-ratelimit-|request-id|x-request-id|retry-after)/i.test(k)) out.set(k, v); });
  const left = res.headers?.get?.("anthropic-ratelimit-tokens-remaining");
  if (left && !out.has("x-ratelimit-remaining-tokens")) out.set("x-ratelimit-remaining-tokens", left);
  return out;
}

async function asChatJson(res, parse, model) {
  try {
    const data = await res.json();
    return new Response(JSON.stringify(parse(data, model)), { status: 200, headers: keptHeaders(res, "application/json") });
  } catch (e) {
    return new Response(JSON.stringify({ error: { message: `relay response conversion failed: ${e.message}` } }), { status: 502, headers: keptHeaders(res, "application/json") });
  }
}

/**
 * POST one Chat Completions body to provider p. Resolves to a Response in the OpenAI shape (JSON, or SSE
 * when body.stream). A failed status comes back untouched, so callers read the relay's own error text.
 */
export async function postChat(p, body, { key, signal, headers = {}, query = "", fetch: f = fetch } = {}) {
  const fmt = formatOf(p);
  const u = chatUrl(p, body);
  const url = query ? `${u}${u.includes("?") ? "&" : "?"}${query}` : u;
  const payload = fmt === "anthropic" ? toAnthropic(body) : fmt === "responses" ? toResponses(body) : fmt === "gemini" ? toGemini(body) : body;
  const res = await f(url, { method: "POST", headers: { ...headersFor(p, key), ...headers }, signal, body: JSON.stringify(payload) });
  if (!res.ok || fmt === "openai") return res;
  if (fmt === "anthropic") {
    if (body.stream) return new Response(streamToOpenAI(res.body), { status: 200, headers: keptHeaders(res, "text/event-stream") });
    return asChatJson(res, (d) => fromMessage(d), body.model);
  }
  if (fmt === "responses") {
    if (body.stream) return new Response(streamResponsesToOpenAI(res.body, body.model), { status: 200, headers: keptHeaders(res, "text/event-stream") });
    return asChatJson(res, (d, m) => fromResponses(d, m), body.model);
  }
  if (body.stream) return new Response(streamGeminiToOpenAI(res.body, body.model), { status: 200, headers: keptHeaders(res, "text/event-stream") });
  return asChatJson(res, (d, m) => fromGemini(d, m), body.model);
}

// Model ids in the listing shapes OpenAI, Anthropic and common gateways use: the standard
// {data: [{id}]}, an enriched {models: {id: {...}}} map, or a {models: [{id, name}]} array (Gemini).
// Non-generative Gemini entries (embedding, aqa) are skipped. Malformed entries never hide the rest.
export function modelIds(body) {
  const out = [], seen = new Set();
  const add = (id) => { if (typeof id === "string" && id && !seen.has(id)) { seen.add(id); out.push(id); } };
  const data = body?.data;
  if (Array.isArray(data)) {
    for (const m of data) add(typeof m === "string" ? m : m?.id);
    return out;
  }
  const models = body?.models;
  if (Array.isArray(models)) {
    for (const m of models) {
      if (typeof m === "string") add(m);
      else {
        if (Array.isArray(m?.supportedGenerationMethods) && !m.supportedGenerationMethods.includes("generateContent")) continue;
        add(m?.id ?? (typeof m?.name === "string" ? m.name.replace(/^models\//, "") : undefined));
      }
    }
  } else if (models && typeof models === "object") {
    for (const [key, m] of Object.entries(models)) {
      if (!m || typeof m !== "object" || Array.isArray(m)) continue;
      add(key || m.id);
    }
  }
  return out;
}

/** GET the model names a provider lists, or null when it serves no readable listing. */
export async function listModels(p, { key, signal, fetch: f = fetch } = {}) {
  try {
    const r = await f(modelsUrl(p), { headers: { accept: "application/json", ...headersFor(p, key, { json: false }) }, signal });
    if (!r.ok) return null;
    const ids = modelIds(await r.json());
    return ids.length ? ids : null;
  } catch { return null; }
}
