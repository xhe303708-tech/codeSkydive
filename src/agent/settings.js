// Per-run agent settings, re-read from config.json at the start of every run so the app's
// Settings take effect without a restart:
//   agent.speed         fast | balanced | thorough: planner reasoning effort and the hard cap on
//                       model turns (a run that stalls ends sooner; see budget.js)
//   agent.instructions  custom instructions appended to the system prompt
//   agent.memoryProvider  provider for the observer and reflector (default: the planner's)
// and the agent memory (the runs and thread in the state database): the last runs and the current
// thread, shown to the planner as context. POST /agent/memory/reset clears it.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { loadConfig } from "../config.js";
import { StateStore } from "../state-store/index.js";
import { SYSTEM_PROMPT } from "./tools.js";
import { reasoningLevel, withReasoning, checkLevel, CLAUDE_EFFORTS } from "./reasoning.js";

export const DECIDERS = ["auto", "mcp", "opencode", "local"];
export const SPEEDS = {
  fast: { reasoning: "off", maxTurns: 40 },
  balanced: { reasoning: "low", maxTurns: 60 },
  thorough: { reasoning: "high", maxTurns: 100 },
};
const MEMORY_RUNS = 8;

// Live video (Settings > Model > Live video): agent.realtime on and agent.provider a realtime provider. It runs on
// the user's own key; the provider's name, else undefined.
export const livePlanner = (settings, providers = []) =>
  settings?.realtime === true && providers.some((x) => x.name === settings.provider && x.realtime) ? settings.provider : undefined;

export function agentSettings(rt) {
  let agent = rt.cfg.agent ?? {};
  if (rt.cfg.file) {
    try {
      const fresh = loadConfig({ ...process.env, CODESKYDIVE_CONFIG: rt.cfg.file });
      agent = fresh.agent ?? agent;
      refreshProviders(rt, fresh);
    } catch (e) { rt.log?.(`agent: config not re-read: ${e.message}`); }
  }
  const speed = SPEEDS[agent.speed] ? agent.speed : "fast";
  const reasoningBy = agent.reasoning && typeof agent.reasoning === "object" ? agent.reasoning : {};
  return { ...agent, speed, ...SPEEDS[speed], reasoningBy, maxTurns: agent.maxTurns ?? SPEEDS[speed].maxTurns };
}

// Providers saved in Settings without a restart (Windows "Save", a hand edit) reach the planner: the file's
// list and default provider replace the ones read at start. A file that is unreadable or lists no providers
// (loadConfig would fall back to the built-in default) changes nothing. MCP grounding keeps its provider
// until a restart.
function refreshProviders(rt, fresh) {
  if (fresh.configError || fresh.configWarning || !Array.isArray(rt.cfg.providers) || !rt.cfg.provider) return;
  let listed = false;
  try { listed = JSON.parse(readFileSync(rt.cfg.file, "utf8").replace(/^\uFEFF/, "")).providers?.length > 0; } catch { /* unreadable */ }
  if (!listed) return;
  rt.cfg.providers = fresh.providers;
  rt.cfg.provider = fresh.provider;
}

// Persist decider settings (decider, provider, claudeModel, claudeEffort, reasoning: {provider, level}, and from the
// command bar's switches realtime, beforeLive: decider.js) to config.json while preserving unrelated keys, and
// mirror them onto rt.cfg.agent so tests without a file work the same way.
export function saveAgentSettings(rt, patch = {}) {
  // The file wins when it reads: a key removed there (by hand or by the app's Settings) stays removed.
  let next = { ...(rt.cfg.agent ?? {}) };
  if (rt.cfg.file && existsSync(rt.cfg.file)) {
    try { next = { ...(JSON.parse(readFileSync(rt.cfg.file, "utf8").replace(/^\uFEFF/, "")).agent ?? {}) }; } catch { /* keep the copy in memory */ }
  }
  if (patch.decider !== undefined) {
    if (!DECIDERS.includes(patch.decider)) throw new Error(`decider must be one of ${DECIDERS.join(", ")}`);
    next.decider = patch.decider;
  }
  if (patch.provider !== undefined) {
    const name = String(patch.provider).trim();
    if (!name) delete next.provider;
    else if (!rt.cfg.providers?.some((p) => p.name === name)) throw new Error(`unknown provider "${name}"`);
    else next.provider = name;
  }
  if (patch.model !== undefined) { const m = String(patch.model ?? "").trim(); if (m) next.model = m; else delete next.model; }
  if (patch.provider !== undefined && patch.model === undefined && next.model) {
    const np = rt.cfg.providers?.find((p) => p.name === next.provider);
    const models = np ? (Array.isArray(np.models) ? np.models : [np.model]) : [];
    if (!models.includes(next.model)) delete next.model;
  }
  // Live video (decider.js): a false or empty value removes the key, as the app's Settings do.
  if (patch.realtime !== undefined) { if (patch.realtime) next.realtime = true; else delete next.realtime; }
  if (patch.beforeLive !== undefined) { if (patch.beforeLive) next.beforeLive = String(patch.beforeLive); else delete next.beforeLive; }
  if (patch.claudeModel !== undefined) {
    const m = String(patch.claudeModel).trim();
    if (!m) delete next.claudeModel;
    else next.claudeModel = m;
  }
  if (patch.claudeEffort !== undefined) {
    const e = String(patch.claudeEffort).trim();
    if (!e) delete next.claudeEffort;
    else if (!CLAUDE_EFFORTS.includes(e) && e !== "default") throw new Error(`claude effort must be one of ${CLAUDE_EFFORTS.join(", ")} or default`);
    else next.claudeEffort = e;
  }
  if (patch.opencodeModel !== undefined) {
    const m = String(patch.opencodeModel).trim();
    if (!m) delete next.opencodeModel;
    else next.opencodeModel = m;
  }
  if (patch.reasoning !== undefined) {
    const { provider, level } = patch.reasoning ?? {};
    const p = rt.cfg.providers?.find((x) => x.name === provider);
    if (!p) throw new Error(`unknown provider "${provider}"`);
    next.reasoning = { ...(next.reasoning ?? {}), [p.name]: checkLevel(p, String(level ?? "").trim()) };
  }
  rt.cfg.agent = next;
  // The service-managed OpenCode decider starts/stops with the decider value (channel/opencode.js).
  rt.deciderHost?.sync(next.decider ?? "auto");
  if (rt.cfg.file) {
    let root = {};
    if (existsSync(rt.cfg.file)) {
      try {
        root = JSON.parse(readFileSync(rt.cfg.file, "utf8").replace(/^\uFEFF/, ""));
      } catch (e) {
        rt.log?.(`agent: config not written (unreadable): ${e.message}`);
        return agentSettings(rt);
      }
    }
    root.agent = next;
    mkdirSync(dirname(rt.cfg.file), { recursive: true });
    writeFileSync(rt.cfg.file, JSON.stringify(root, null, 2) + "\n");
  }
  return agentSettings(rt);
}

// Provider config for the planner: the thinking level picked for this provider (agent.reasoning),
// else the speed's level where the provider speaks chat_template_kwargs.reasoning_effort (oMLX,
// vLLM, SGLang). A provider with no known way to send a level gets nothing: a remote gateway would
// reject an unknown field (reasoning.js). Memory and intent brains pass {reasoning: "off"} only.
export function plannerConfig(p, settings = {}) {
  const level = reasoningLevel(p, settings);
  // A provider's own default level thinks too, so it gets the same room as a pick.
  const picked = (settings.reasoningBy?.[p.name] !== undefined && level === settings.reasoningBy[p.name]) || (level !== null && level === p.reasoningDefault);
  const base = withReasoning(p, level, { picked });
  // A model picked from this provider's catalog (agent.model) overrides its default model for planning.
  const model = typeof settings.model === "string" && settings.model.trim() ? settings.model.trim() : undefined;
  return model && !base.realtime ? { ...base, model } : base;
}

// Agent memory in the state database: the last runs of every thread (instruction, steers, answer,
// state) and the current thread's observations (thread.js). Stopped and steered runs count too:
// switching tasks is the common case. A directory opens its own <dir>/state.db; a shared
// StateStore is used as is (the service shares one connection with tokens and export).
export class AgentMemory {
  constructor(source) {
    this.ownsStore = !(source instanceof StateStore);
    this.store = this.ownsStore ? new StateStore(join(source, "state.db")) : source;
    this.file = this.store.path;
  }

  read() { return { runs: this.load(), thread: this.loadThread() }; }

  write(v) { this.store.replaceMemory(v); }

  load() { return this.store.runs(); }

  loadThread() { return this.store.thread(); }

  saveThread(thread) { this.store.saveThread(thread); }

  remember(run) {
    if (!run.result) return;
    const said = run.said ?? [run.instruction];
    const entry = { at: new Date().toISOString(), instruction: said.join(" / "), answer: run.result.text, ok: run.result.ok, state: run.result.state, ...(run.threadId && { thread: run.threadId }) };
    this.store.addRun(entry, MEMORY_RUNS);
  }

  reset() { this.store.resetMemory(); }

  close() { if (this.ownsStore) this.store.close(); }
}

// `past`: runs to show as recent tasks (an array, or an AgentMemory to read them from).
// `current`: this run's instruction. An earlier run with the same words is left out: the request
// is being made again, and that run's answer ("I have created …") would read as already done.
const sameWords = (a, b) => String(a).trim().toLowerCase().replace(/\s+/g, " ") === String(b).trim().toLowerCase().replace(/\s+/g, " ");

export function systemPrompt(settings, past = [], current = "") {
  let s = SYSTEM_PROMPT;
  const runs = (Array.isArray(past) ? past : past.load()).filter((r) => !current || !sameWords(r.instruction, current));
  if (runs.length) {
    s += `\n\nRecent tasks, newest last (context only: an answer is what was said then, not the screen now; do not redo them unless asked. What blocked them, such as a locked screen or a missing window, may have changed since: look again with a tool before you answer from them):\n` +
      runs.map((r) => `- "${r.instruction}" -> ${r.state === "stopped" ? "(stopped by the user)" : `${r.ok ? "" : "(not finished) "}${String(r.answer).slice(0, 200)}`}`).join("\n");
  }
  if (typeof settings.instructions === "string" && settings.instructions.trim()) {
    s += `\n\nThe user's standing instructions:\n${settings.instructions.trim().slice(0, 4000)}`;
  }
  return s;
}
