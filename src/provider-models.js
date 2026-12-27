// Model discovery for a saved or unsaved relay (the Fetch models button in Settings > Model and
// providers.models over MCP): GET the provider's model listing with the form's current base URL,
// API key and format, without a chat request and without writing config or keys. OpenAI Chat Completions
// and OpenAI Responses use bearer auth; Anthropic uses x-api-key and anthropic-version (bearer fallback
// for ANTHROPIC_AUTH_TOKEN); Gemini uses x-goog-api-key. Auto tries OpenAI, Anthropic, then Gemini.
// Patterned after DSH's discoverModels and CC Switch's Fetch Models: candidates only, never a write.
// Results and errors never carry the key (redact).
import { resolveApiKey } from "./config.js";
import { normalizeBaseUrl, redact } from "./providers.js";
import { canonicalFormat, listWireOf, headersFor, modelIds, modelsUrl } from "./relay/transport.js";

const TIMEOUT_MS = 12000;
const MAX_BYTES = 4 * 1024 * 1024;

// What the user can do about a failed listing.
function hint(r, auto) {
  if (r.unreachable) return "check the base URL, and that this computer can reach it (a proxy or firewall may block it)";
  if (r.status === 401 || r.status === 403) return "the API key was refused: check it, and that it may use the model list";
  if (r.status === 404 || r.status === 405) {
    return auto
      ? "no model list answered at this base URL; enter the model name by hand, or check the relay's API address"
      : "no model list is served here; enter the model name by hand";
  }
  if (r.status === 429) return "the relay is rate limiting or out of credit";
  if (r.status >= 500) return "the relay answered with a server error; try again or ask its operator";
  if (r.tooBig || r.empty || r.notJson) return "enter the model name by hand; this endpoint does not serve a readable model list";
  return null;
}

async function listOnce(target, key, { fetch: f, timeoutMs }) {
  const t0 = Date.now();
  // Responses relays serve the OpenAI /models listing; Gemini serves /models with x-goog-api-key.
  const wire = { ...target, format: listWireOf(target.format) };
  try {
    const res = await f(modelsUrl(wire), {
      headers: { accept: "application/json", ...headersFor(wire, key, { json: false }) },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const ms = Date.now() - t0;
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      return { ok: false, status: res.status, ms, text };
    }
    const declared = Number(res.headers?.get?.("content-length") ?? Number.NaN);
    if (Number.isFinite(declared) && declared > MAX_BYTES) {
      try { await res.body?.cancel?.(); } catch { /* best-effort cleanup */ }
      return { ok: false, status: res.status, ms, tooBig: true };
    }
    const text = await res.text();
    if (text.length > MAX_BYTES) return { ok: false, status: res.status, ms, tooBig: true };
    let body;
    try { body = JSON.parse(text); } catch { return { ok: false, status: res.status, ms, notJson: true }; }
    const models = modelIds(body);
    if (!models.length) return { ok: false, status: res.status, ms, empty: true };
    return { ok: true, status: res.status, ms, models };
  } catch (e) {
    return { ok: false, ms: Date.now() - t0, unreachable: true, error: `unreachable: ${redact(e.cause?.message ?? e.message, key)}` };
  }
}

function success(r, target) {
  return {
    ok: true, format: target.format, base_url: target.baseUrl,
    ...(target.auth === "bearer" && { auth: "bearer" }),
    models: r.models, models_total: r.models.length, status: r.status, ms: r.ms,
  };
}

function failure(r, target, key, auto) {
  const out = { ok: false, format: target.format, base_url: target.baseUrl, ...(target.auth === "bearer" && { auth: "bearer" }) };
  if (r.unreachable) out.error = r.error;
  else if (r.tooBig) out.error = "the endpoint's model list is too large";
  else if (r.notJson) out.error = "the endpoint did not answer with a model list";
  else if (r.empty) out.error = "the endpoint listed no models";
  else out.error = `HTTP ${r.status}: ${redact(r.text ?? "", key).replace(/\s+/g, " ").slice(0, 240)}`;
  for (const k of ["status", "ms"]) if (r[k] !== undefined) out[k] = r[k];
  const h = hint(r, auto);
  if (h) out.hint = h;
  return out;
}

/** Try the Gemini native format first when the URL clearly points at a Gemini versioned endpoint. */
export function looksGeminiUrl(baseUrl) {
  const s = String(baseUrl ?? "");
  return /generativelanguage\.googleapis\.com/i.test(s) || /\/v1beta(\/|$|\?)/.test(s);
}

/**
 * Ask a provider which models it lists, with the unsaved form's current base URL, API key and format.
 * Returns {ok, format, base_url, models?, models_total?, status?, ms?, auth?, error?, hint?}.
 */
export async function discoverProviderModels(p, { fetch: f = fetch, env = process.env, timeoutMs = TIMEOUT_MS } = {}) {
  let key;
  try { key = p.apiKey ?? resolveApiKey(p, env); } catch (e) { return { ok: false, error: `API key lookup failed: ${redact(e.message)}` }; }
  const auto = !p.format || p.format === "auto";
  const formats = auto ? (looksGeminiUrl(p.baseUrl) ? ["gemini", "openai", "anthropic"] : ["openai", "anthropic", "gemini"]) : [canonicalFormat(p.format)];
  const tried = [];
  for (const format of formats) {
    let base;
    try { base = normalizeBaseUrl(p.baseUrl, format); } catch (e) { return { ok: false, error: e.message }; }
    let target = { ...p, baseUrl: base, format };
    let r = await listOnce(target, key, { fetch: f, timeoutMs });
    // An Anthropic relay set up for ANTHROPIC_AUTH_TOKEN wants the key as a bearer token.
    if (format === "anthropic" && r.status === 401 && target.auth !== "bearer" && key) {
      const bearer = { ...target, auth: "bearer" };
      const r2 = await listOnce(bearer, key, { fetch: f, timeoutMs });
      if (r2.ok) { r = r2; target = bearer; }
    }
    tried.push({ r, target });
    if (r.ok) return success(r, target);
    if (r.unreachable) break;
  }
  const picked = auto ? (tried.find((t) => ![404, 405].includes(t.r.status)) ?? tried[0]) : tried[0];
  return failure(picked.r, picked.target, key, auto);
}
