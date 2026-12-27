// Configuration: a JSON file (CODESKYDIVE_CONFIG, default ~/.config/codeskydive/config.json on macOS,
// %APPDATA%\codeSkydive\config.json on Windows; src/platform/) plus environment overrides for the
// active vision provider. Any OpenAI-compatible endpoint works: a local server, an open-model
// gateway, or a hosted API.
import { readFileSync, existsSync } from "node:fs";
import "./env-compat-init.js";
import { withEnvAliases } from "./env-compat.js";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { platform } from "./platform/index.js";
import { CONVENTIONS } from "./vision/grounding.js";
import { savedKey } from "./provider-keys.js";
import { pointConfig } from "./point/config.js";

// The built-in local preset: Qwen4 served by oMLX with reasoning off (fast grounding). It is the vision model behind
// the MCP tools until the user sets another; the planner is the user's own provider (src/agent/planner-pick.js).
export const DEFAULT_PROVIDER = {
  name: "local-qwen4",
  baseUrl: "http://127.0.0.1:8130/v1",
  model: "qwen4",
  convention: "norm1000",
  stream: true,
  extraBody: { chat_template_kwargs: { reasoning_effort: "off" } },
};

export const MCP_OUTPUT_MODES = ["compatible", "compact"];

export function mcpOutputModeConfig(env = process.env, fromFile = {}, warnings = []) {
  const rawEnv = env.CODESKYDIVE_MCP_OUTPUT_MODE?.trim();
  if (rawEnv) {
    if (!MCP_OUTPUT_MODES.includes(rawEnv)) {
      throw new Error(`CODESKYDIVE_MCP_OUTPUT_MODE must be one of ${MCP_OUTPUT_MODES.join(", ")}, not "${rawEnv}"`);
    }
    return rawEnv;
  }
  const rawFile = fromFile.mcpOutputMode ?? fromFile.mcp?.outputMode;
  if (rawFile != null && rawFile !== "") {
    const v = String(rawFile).trim();
    if (!MCP_OUTPUT_MODES.includes(v)) {
      warnings.push(`unknown mcpOutputMode "${v}"; falling back to "compatible"`);
      return "compatible";
    }
    return v;
  }
  return "compatible";
}

function readConfigFile(file) {
  if (!existsSync(file)) return { fromFile: {}, configError: null };
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { fromFile: {}, configError: `${file} must be a JSON object` };
    }
    return { fromFile: parsed, configError: null };
  } catch (e) {
    return { fromFile: {}, configError: `${file} is not valid JSON: ${e.message}` };
  }
}

export function loadConfig(rawEnv = process.env) {
  const env = withEnvAliases(rawEnv);
  const file = platform.configFile(env);
  const { fromFile, configError } = readConfigFile(file);
  const warnings = configError ? [configError] : [];
  const rawProviders = Array.isArray(fromFile.providers)
    ? fromFile.providers.filter((p) => p && typeof p === "object" && typeof p.name === "string" && p.name.trim())
    : [];
  const providers = rawProviders.length ? rawProviders : [DEFAULT_PROVIDER];
  if (Array.isArray(fromFile.providers) && !rawProviders.length) {
    warnings.push(`providers in ${file} is empty; falling back to "${DEFAULT_PROVIDER.name}"`);
  }
  const wanted = env.CODESKYDIVE_PROVIDER ?? fromFile.provider ?? providers[0].name;
  let base = providers.find((p) => p.name === wanted);
  if (!base) {
    if (env.CODESKYDIVE_PROVIDER) throw new Error(`provider "${wanted}" not in ${file}`);
    base = providers[0];
    warnings.push(`provider "${wanted}" not in ${file}; falling back to "${base.name}"`);
  }
  const providerBase = {
    ...base,
    ...(env.CODESKYDIVE_BASE_URL && { baseUrl: env.CODESKYDIVE_BASE_URL }),
    ...(env.CODESKYDIVE_MODEL && { model: env.CODESKYDIVE_MODEL }),
    ...(env.CODESKYDIVE_API_KEY_ENV && { apiKeyEnv: env.CODESKYDIVE_API_KEY_ENV }),
    ...(env.CODESKYDIVE_CONVENTION && { convention: env.CODESKYDIVE_CONVENTION }),
    ...(env.CODESKYDIVE_STREAM && { stream: env.CODESKYDIVE_STREAM !== "0" }),
  };
  // visionModel binds the vision role to one model from this provider's catalog without changing the
  // provider's default model (which the planner or other roles on the same provider still use).
  const visionModel = typeof fromFile.visionModel === "string" && fromFile.visionModel.trim() ? fromFile.visionModel.trim() : null;
  const provider = visionModel && !env.CODESKYDIVE_MODEL ? { ...providerBase, model: visionModel } : providerBase;
  if (!CONVENTIONS.includes(provider.convention ?? "norm1000")) {
    if (env.CODESKYDIVE_CONVENTION) throw new Error(`convention must be one of ${CONVENTIONS.join(", ")}`);
    warnings.push(`unknown convention "${provider.convention}" for "${provider.name}"; falling back to "norm1000"`);
    provider.convention = "norm1000";
    providerBase.convention = "norm1000";
  }
  const mcpOutputMode = mcpOutputModeConfig(env, fromFile, warnings);
  const configWarning = warnings.length ? warnings.join("; ") : null;
  if (configWarning) console.error(`codeskydive config: ${configWarning}`);
  const agentCfg = { ...(fromFile.agent ?? {}), ...(env.CODESKYDIVE_AGENT_PROVIDER && { provider: env.CODESKYDIVE_AGENT_PROVIDER }) };
  return {
    file,
    provider,
    providers: providers.map((p) => (p.name === providerBase.name ? providerBase : p)),
    agent: agentCfg,
    // CODESKYDIVE_PROVIDER names the active provider on purpose, so even the built-in preset counts as the user's pick.
    ...(env.CODESKYDIVE_PROVIDER && { explicitProvider: true }),
    mcpOutputMode,
    point: pointConfig(env, fromFile), // point shots: where they are kept and forwarded (src/point/)
    ...(configError && { configError }),
    ...(configWarning && { configWarning }),
    // backend: native (default, codeSkydive's own helper app; founder 2026-12-16) or chatgpt (the
    // ChatGPT desktop app's computer-use runtime, at `app`); see src/executor/native/backend.js.
    executor: executorConfig(env, fromFile),
    pollMs: Number(env.CODESKYDIVE_POLL_MS || fromFile.pollMs || 250),
    logDir: env.CODESKYDIVE_LOG_DIR || platform.stateDir(),
    // The service log is synchronous by default, so a SIGKILL loses no line. A positive value opts
    // into batched writes (faster, but the last buffered lines can be lost on SIGKILL).
    logBufferMs: Number(env.CODESKYDIVE_LOG_BUFFER_MS || fromFile.logBufferMs || 0),
    // Local run traces (docs/run-traces.md): the folder, or null when "traces": false.
    traces: env.CODESKYDIVE_TRACES_DIR || (fromFile.traces === false ? null : join(env.CODESKYDIVE_LOG_DIR || platform.stateDir(), "traces")),
  };
}

// Executor settings: the file's `executor` object ({backend, nativeApp, socket}) and the older
// top-level `chatgptApp`, overridden by CODESKYDIVE_EXECUTOR, CODESKYDIVE_CHATGPT_APP,
// CODESKYDIVE_NATIVE_APP and CODESKYDIVE_NATIVE_SOCKET.
export function executorConfig(env, fromFile = {}) {
  const f = fromFile.executor ?? {};
  const cfg = {
    backend: env.CODESKYDIVE_EXECUTOR || f.backend || "native",
    app: env.CODESKYDIVE_CHATGPT_APP || f.app || fromFile.chatgptApp || "/Applications/ChatGPT.app",
  };
  const nativeApp = env.CODESKYDIVE_NATIVE_APP || f.nativeApp;
  const socket = env.CODESKYDIVE_NATIVE_SOCKET || f.socket;
  if (nativeApp) cfg.nativeApp = nativeApp;
  if (socket) cfg.socket = socket;
  if (!["chatgpt", "native"].includes(cfg.backend)) {
    // A typo in the file must not stop the service from starting (the app would never connect); an
    // explicit CODESKYDIVE_EXECUTOR is a developer's choice and still fails loudly.
    if (env.CODESKYDIVE_EXECUTOR) throw new Error(`executor backend must be chatgpt or native, not "${cfg.backend}"`);
    console.error(`codeskydive config: executor backend "${cfg.backend}" is unknown; using "native"`);
    cfg.backend = "native";
  }
  return cfg;
}

// API key of a provider: apiKey, the variable named by apiKeyEnv, a key an agent or a relay card saved
// (provider-keys.json, src/provider-keys.js; read fresh each time, so it applies without a restart), a key pasted in the app's Model
// settings, or the output of apiKeyCommand (an argv array, e.g. a Keychain lookup), read once and kept
// in memory only. A pasted key lives in the Keychain (macOS) or Credential Manager (Windows); the app
// hands it to the service it starts in the variable storedKeyVar(name), never through the config file.
export const storedKeyVar = (name) => `CODESKYDIVE_KEY_${String(name).toUpperCase().replace(/[^A-Z0-9]/g, "_")}`;
const keyCache = new Map();
export function resolveApiKey(p, rawEnv = process.env) {
  const env = withEnvAliases(rawEnv);
  if (p.apiKey) return p.apiKey;
  if (p.apiKeyEnv && env[p.apiKeyEnv]) return env[p.apiKeyEnv];
  const saved = p.name ? savedKey(p.name, env) : undefined;
  if (saved) return saved;
  if (p.name && env[storedKeyVar(p.name)]) return env[storedKeyVar(p.name)];
  if (Array.isArray(p.apiKeyCommand)) {
    const k = p.apiKeyCommand.join("\0");
    if (!keyCache.has(k)) keyCache.set(k, execFileSync(p.apiKeyCommand[0], p.apiKeyCommand.slice(1), { timeout: 10000 }).toString().trim());
    return keyCache.get(k);
  }
  return undefined;
}

// Context window of a planner provider, in tokens: the optional `contextTokens` field of its
// provider entry. The agent derives its memory thresholds from it (see src/agent/projection.js);
// the default is conservative, for small local models.
export const DEFAULT_CONTEXT_TOKENS = 32768;
export const contextTokens = (p) => (Number.isFinite(p?.contextTokens) && p.contextTokens > 0 ? p.contextTokens : DEFAULT_CONTEXT_TOKENS);
