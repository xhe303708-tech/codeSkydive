// Cloud voice: the active provider's OpenAI-compatible /audio/speech endpoint. Provider base URL and key
// are read-only from the existing config (config.json providers) and provider-keys.json; the key is
// never logged or echoed. Probe and synthesis accept an injected fetch implementation so unit tests run
// against a fake Response without touching the network.
import { existsSync, readFileSync } from "node:fs";
import { platform } from "../platform/index.js";
import { savedKey } from "../provider-keys.js";

/** Resolves the active provider's base URL and saved key (read-only), or nulls when none is configured. */
export function resolveCloudCredentials({ baseUrl, apiKey } = {}) {
  if (baseUrl && apiKey) return { baseUrl, apiKey };
  let cfg = {};
  try {
    const file = platform.configFile();
    if (existsSync(file)) cfg = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch { cfg = {}; }
  const providers = Array.isArray(cfg.providers) ? cfg.providers.filter((p) => p && typeof p.name === "string") : [];
  const picked = providers.find((p) => p.name === cfg.provider) ?? providers[0] ?? null;
  const url = baseUrl ?? picked?.baseUrl ?? null;
  const key = apiKey ?? picked?.apiKey ?? (picked ? savedKey(picked.name) : undefined);
  return { baseUrl: url, apiKey: key };
}

/** Normalizes a provider base URL to its /audio/speech path (a trailing /v1 is kept, others get /v1). */
export function speechEndpoint(baseUrl) {
  const b = (baseUrl ?? "").trim().replace(/\/+$/, "");
  if (!b) return null;
  if (b.includes("/audio/speech")) return b;
  if (/\/v\d+$/.test(b)) return `${b}/audio/speech`;
  return `${b}/v1/audio/speech`;
}

function isJsonBody(buf) {
  const head = buf.subarray(0, 1).toString("utf8").trimStart();
  return head === "{" || head === "[";
}

/**
 * Probes the cloud endpoint with a tiny request. Valid only on HTTP 2xx, an audio (or octet-stream)
 * body over 200 bytes, and no JSON `error` in the response.
 * @param {{ fetchImpl?: typeof fetch, timeoutMs?: number, modelOverride?: string, baseUrl?: string, apiKey?: string }} [opts]
 */
export async function probeCloudTts({ fetchImpl = fetch, timeoutMs = 8000, modelOverride, baseUrl, apiKey } = {}) {
  const started = Date.now();
  const creds = resolveCloudCredentials({ baseUrl, apiKey });
  if (!creds.baseUrl || !creds.apiKey) return { supported: false, reason: "no provider or API key configured" };
  const url = speechEndpoint(creds.baseUrl);
  if (!url) return { supported: false, reason: "provider base URL is empty" };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetchImpl(url, {
      method: "POST",
      signal: controller.signal,
      headers: { "content-type": "application/json", authorization: `Bearer ${creds.apiKey}` },
      body: JSON.stringify({ model: modelOverride || "tts-1", input: "Hi", voice: "alloy", response_format: "mp3" }),
    });
    const buf = Buffer.from(await resp.arrayBuffer());
    const contentType = resp.headers.get("content-type") ?? "";
    if (!resp.ok) return { supported: false, reason: `HTTP ${resp.status}`, latencyMs: Date.now() - started };
    if ((contentType.startsWith("application/json") || isJsonBody(buf)) && buf.length > 0) {
      try {
        const err = JSON.parse(buf.toString("utf8"));
        if (err && err.error) return { supported: false, reason: typeof err.error === "string" ? err.error : (err.error.message || "provider error"), latencyMs: Date.now() - started };
      } catch { /* JSON parse failed: treat as audio */ }
    }
    if (!(contentType.startsWith("audio/") || contentType.includes("application/octet-stream"))) {
      return { supported: false, reason: `unexpected content type ${contentType || "unknown"}`, latencyMs: Date.now() - started };
    }
    if (buf.length <= 200) return { supported: false, reason: "audio body too small", latencyMs: Date.now() - started };
    return { supported: true, latencyMs: Date.now() - started };
  } catch (e) {
    return { supported: false, reason: String(e?.message ?? e), latencyMs: Date.now() - started };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Synthesizes text over the cloud endpoint. Throws a clean Error on a non-audio response.
 * @param {string} text
 * @param {{ voice?: string, model?: string, rate?: number, baseUrl?: string, apiKey?: string, fetchImpl?: typeof fetch }} [opts]
 */
export async function synthesizeCloud(text, { voice, model, baseUrl, apiKey, fetchImpl = fetch } = {}) {
  const creds = resolveCloudCredentials({ baseUrl, apiKey });
  const url = speechEndpoint(creds.baseUrl);
  if (!url || !creds.apiKey) throw new Error("cloud TTS is not configured");
  const resp = await fetchImpl(url, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${creds.apiKey}` },
    body: JSON.stringify({ model: model || "tts-1", input: text, voice: voice || "alloy", response_format: "mp3" }),
  });
  const buf = Buffer.from(await resp.arrayBuffer());
  const contentType = resp.headers.get("content-type") ?? "";
  if (!resp.ok || !(contentType.startsWith("audio/") || contentType.includes("application/octet-stream"))) {
    let reason = `HTTP ${resp.status}`;
    try { const err = JSON.parse(buf.toString("utf8")); if (err?.error) reason = typeof err.error === "string" ? err.error : err.error.message; } catch { /* keep HTTP status */ }
    throw new Error(reason);
  }
  return { audio: buf, mime: contentType.startsWith("audio/") ? contentType.split(";")[0].trim() : "audio/mpeg" };
}
