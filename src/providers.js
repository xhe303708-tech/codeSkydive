// Model providers as a user manages them: add a relay (中转站) or any OpenAI (Chat Completions or
// Responses), Anthropic Messages or Gemini endpoint, keep a model catalog on each, switch vision and
// planner (to the same provider or different models on it), test it, remove it, give it fallbacks.
// One write path for the app's Settings (POST /providers/*) and for agents over MCP (providers.*).
//
// config.json keeps the provider entries (unrelated keys survive every write); an API key set here goes to
// provider-keys.json in the state folder (mode 0600), never to config.json, and is read by resolveApiKey.
// No function here logs or returns a key: results say only where a key comes from.
import { existsSync, readFileSync } from "node:fs";
import { storedKeyVar, DEFAULT_PROVIDER } from "./config.js";
import { FORMATS as RELAY_FORMATS, canonicalFormat, formatOf } from "./relay/transport.js";
import { readKeys, writeKeys, writeAtomic, savedKey } from "./provider-keys.js";

export const USES = ["both", "vision", "planner"];
export const FORMATS = RELAY_FORMATS;
const AUTHS = ["x-api-key", "bearer"];

// Every literal key and anything shaped like a bearer secret is masked before text leaves this module.
export function redact(text, ...keys) {
  let s = String(text ?? "");
  for (const k of keys) if (k && k.length >= 4) s = s.split(k).join("***");
  return s.replace(/\b(sk|ak|key|pk)-[A-Za-z0-9_-]{8,}/g, "$1-***").replace(/(Bearer\s+)\S+/gi, "$1***");
}

export function readRoot(file) {
  if (!existsSync(file)) return {};
  const v = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error(`${file} must be a JSON object`);
  return v;
}

const writeRoot = (file, root) => writeAtomic(file, `${JSON.stringify(root, null, 2)}\n`, 0o644);

/**
 * Base URL as the client wants it: no trailing slash or endpoint. OpenAI and Responses: /v1 when no path
 * was given. Anthropic: ending in /v1, where /messages lives. Gemini: /v1beta when no path was given, an
 * explicit version path such as /v1beta kept as is.
 */
export function normalizeBaseUrl(raw, format = "openai") {
  const fmt = canonicalFormat(format);
  let u;
  try { u = new URL(String(raw ?? "").trim()); } catch { throw new Error("base_url must be a full URL such as https://relay.example.com/v1"); }
  if (!/^https?:$/.test(u.protocol)) throw new Error("base_url must start with http:// or https://");
  let path = u.pathname.replace(/\/+$/, "")
    .replace(/\/models\/[^/]+:(?:stream)?[gG]enerateContent$/, "")
    .replace(/\/(chat\/completions|completions|models|messages|responses)$/, "");
  if (fmt === "anthropic" ? !/\/v1$/.test(path) : !path) path = `${path}${fmt === "gemini" ? "/v1beta" : "/v1"}`;
  return `${u.origin}${path}`;
}

function checkFallbacks(list, name, raw) {
  if (!Array.isArray(raw)) throw new Error("fallbacks must be a list of provider names");
  const out = [];
  for (const n of raw.map((x) => String(x).trim()).filter(Boolean)) {
    if (n === name) throw new Error("a provider cannot fall back to itself");
    if (!list.some((p) => p.name === n)) throw new Error(`unknown fallback provider "${n}"; providers.list names them`);
    if (!out.includes(n)) out.push(n);
  }
  return out;
}

export function checkName(name, providers = []) {
  const n = String(name ?? "").trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/.test(n)) throw new Error("name must be 1-48 letters, digits, '.', '_' or '-', starting with a letter or digit");
  const twin = providers.find((p) => p.name !== n && storedKeyVar(p.name) === storedKeyVar(n));
  if (twin) throw new Error(`"${n}" is too close to the existing provider "${twin.name}"; pick another name`);
  return n;
}

const providersOf = (root) => (Array.isArray(root.providers) && root.providers.length ? root.providers.filter((p) => p?.name) : [{ ...DEFAULT_PROVIDER }]);
const modelsOfEntry = (p) => [...new Set((Array.isArray(p?.models) ? p.models : [p?.model]).map((m) => String(m ?? "").trim()).filter(Boolean))];
const cleanModel = (v) => (typeof v === "string" && v.trim() ? v.trim() : undefined);

function withCatalogModel(entry, id) {
  if (!entry) return;
  const list = modelsOfEntry(entry);
  if (id && !list.includes(id)) list.push(id);
  entry.models = list;
}

/** Where a provider's key comes from: config, env, saved (provider-keys.json), app (the app's Keychain), command or none. */
export function keySource(p, env = process.env) {
  if (p.apiKey) return "config";
  if (p.apiKeyEnv && env[p.apiKeyEnv]) return "env";
  if (savedKey(p.name, env)) return "saved";
  if (env[storedKeyVar(p.name)]) return "app";
  if (Array.isArray(p.apiKeyCommand)) return "command";
  return "none";
}

/** The providers in config.json with what serves now; never a key. */
export function listProviders(file, { env = process.env } = {}) {
  const root = readRoot(file);
  const list = providersOf(root);
  const vision = list.some((p) => p.name === root.provider) ? root.provider : list[0].name;
  const chosenPlanner = list.some((p) => p.name === root.agent?.provider) ? root.agent.provider : vision;
  const vp = list.find((p) => p.name === vision);
  const pp = list.find((p) => p.name === chosenPlanner);
  return {
    vision, planner: chosenPlanner,
    vision_model: cleanModel(root.visionModel) ?? vp?.model ?? "",
    planner_model: cleanModel(root.agent?.model) ?? pp?.model ?? "",
    providers: list.map((p) => ({
      name: p.name, base_url: p.baseUrl, model: p.model, format: formatOf(p), convention: p.convention ?? "norm1000",
      stream: p.stream !== false, models: modelsOfEntry(p), key: keySource(p, env),
      ...(Array.isArray(p.fallbacks) && p.fallbacks.length && { fallbacks: p.fallbacks }),
      in_use: [p.name === vision && "vision", p.name === chosenPlanner && "planner"].filter(Boolean),
    })),
  };
}

/** Add or update one provider (and its key, model catalog and stream toggle); with use, switch to it. */
export function setProvider(file, input, { env = process.env } = {}) {
  const root = readRoot(file);
  const list = providersOf(root);
  const name = checkName(input.name, list);
  const old = list.find((p) => p.name === name);
  const firstModel = String(input.model ?? (Array.isArray(input.models) ? input.models.find((m) => String(m ?? "").trim()) : "") ?? "").trim();
  if (!old && (!input.base_url || !firstModel)) throw new Error("a new provider needs base_url and model");
  const entry = { ...(old ?? { convention: "pixels", stream: true }), name };
  if (input.format !== undefined && input.format !== null) {
    const f = canonicalFormat(input.format);
    if (f !== "auto" && !FORMATS.includes(f)) throw new Error(`format must be one of ${FORMATS.join(", ")} or auto`);
    if (f === "auto") entry.format = formatOf(entry);
    else if (f === "openai") delete entry.format;
    else entry.format = f;
  }
  if (input.auth !== undefined) {
    if (!AUTHS.includes(input.auth)) throw new Error(`auth must be one of ${AUTHS.join(", ")}`);
    if (input.auth === "bearer") entry.auth = "bearer"; else delete entry.auth;
  }
  if (input.fallbacks !== undefined) {
    const fb = checkFallbacks(list, name, input.fallbacks);
    if (fb.length) entry.fallbacks = fb; else delete entry.fallbacks;
  }
  if (input.base_url || (input.format !== undefined && entry.baseUrl)) entry.baseUrl = normalizeBaseUrl(input.base_url ?? entry.baseUrl, input.format === "auto" ? entry.format : input.format ?? entry.format);
  if (firstModel) entry.model = firstModel;
  if (input.models !== undefined) {
    if (!Array.isArray(input.models)) throw new Error("models must be a list of model IDs");
    const ids = [...new Set(input.models.map((m) => String(m ?? "").trim()).filter(Boolean))].slice(0, 500);
    if (ids.length) entry.models = ids; else delete entry.models;
  }
  if (!entry.models && entry.model) entry.models = [entry.model];
  else if (entry.model && !entry.models.includes(entry.model)) entry.models.push(entry.model);
  if (input.convention) entry.convention = input.convention;
  if (typeof input.stream === "boolean") entry.stream = input.stream;
  const key = typeof input.api_key === "string" ? input.api_key.trim() : "";
  if (key) {
    // The saved key is the one used: drop sources that would win over it (resolveApiKey order).
    delete entry.apiKey; delete entry.apiKeyEnv; delete entry.apiKeyCommand;
    writeKeys({ ...readKeys(env), [name]: key }, env);
  }
  root.providers = old ? list.map((p) => (p.name === name ? entry : p)) : [...list, entry];
  if (!root.provider) root.provider = list[0].name;
  // Active bindings on this provider follow explicit model picks; legacy {model} updates sync both.
  const catalogGiven = input.models !== undefined;
  if (root.provider === name) {
    const vm = cleanModel(input.vision_model) ?? (input.model && (!catalogGiven || !cleanModel(root.visionModel)) ? firstModel : undefined);
    if (vm) root.visionModel = vm;
  }
  if (root.agent?.provider === name) {
    const pm = cleanModel(input.planner_model) ?? (input.model && (!catalogGiven || !cleanModel(root.agent.model)) ? firstModel : undefined);
    if (pm) root.agent = { ...root.agent, model: pm };
  }
  writeRoot(file, root);
  const used = input.use ? useProvider(file, { name, for: input.for, model: input.model, vision_model: input.vision_model, planner_model: input.planner_model }) : null;
  return {
    name, added: !old, base_url: entry.baseUrl, model: entry.model, models: modelsOfEntry(entry), format: formatOf(entry),
    convention: entry.convention, stream: entry.stream !== false, ...(entry.fallbacks && { fallbacks: entry.fallbacks }),
    key: keySource(entry, env), ...(used && { switched: used.switched }),
  };
}

/** Make a provider (optionally a specific model on it) the vision provider, the planner, or both. */
export function useProvider(file, { name, for: use = "both", model, vision_model, planner_model } = {}) {
  if (!USES.includes(use)) throw new Error(`for must be one of ${USES.join(", ")}`);
  const root = readRoot(file);
  const list = providersOf(root);
  if (!list.some((p) => p.name === name)) throw new Error(`unknown provider "${name}"; providers.list names them`);
  if (!Array.isArray(root.providers) || !root.providers.length) root.providers = list;
  const entry = root.providers.find((p) => p?.name === name);
  if (use !== "planner") {
    root.provider = name;
    const vm = cleanModel(vision_model) ?? cleanModel(model);
    if (vm) { root.visionModel = vm; withCatalogModel(entry, vm); }
    else if (cleanModel(root.visionModel) && !modelsOfEntry(entry).includes(root.visionModel)) delete root.visionModel;
  }
  if (use !== "vision") {
    root.agent = { ...(root.agent ?? {}), provider: name };
    const pm = cleanModel(planner_model);
    if (pm) { root.agent.model = pm; withCatalogModel(entry, pm); }
    else if (cleanModel(root.agent.model) && !modelsOfEntry(entry).includes(root.agent.model)) delete root.agent.model;
  }
  writeRoot(file, root);
  return { name, switched: use };
}

/** Remove a provider and its saved key. The last one stays; a removed active one hands over to the first left. */
export function removeProvider(file, { name } = {}, { env = process.env } = {}) {
  const root = readRoot(file);
  const list = providersOf(root);
  if (!list.some((p) => p.name === name)) throw new Error(`unknown provider "${name}"`);
  if (list.length < 2) throw new Error("the last provider cannot be removed");
  root.providers = list.filter((p) => p.name !== name);
  if (root.provider === name || !root.provider) root.provider = root.providers[0].name;
  if (root.agent?.provider === name) { delete root.agent.provider; delete root.agent.model; }
  const vp = root.providers.find((p) => p.name === root.provider);
  if (cleanModel(root.visionModel) && !modelsOfEntry(vp).includes(root.visionModel)) delete root.visionModel;
  for (const p of root.providers) {
    if (!Array.isArray(p.fallbacks)) continue;
    p.fallbacks = p.fallbacks.filter((n) => n !== name);
    if (!p.fallbacks.length) delete p.fallbacks;
  }
  writeRoot(file, root);
  const keys = readKeys(env);
  if (name in keys) { delete keys[name]; writeKeys(keys, env); }
  return { name, removed: true, vision: root.provider };
}
