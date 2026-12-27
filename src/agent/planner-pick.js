// Which planner decides a command-bar task when the run names none. In order: live video on the user's own
// key (Settings > Model > Live video); a model picked in the command bar (decider.js); a model the user set up
// (a pick in the Agent menu or Model settings, an active provider that is not the built-in Qwen4 preset, their
// own key, Ollama, a relay, an edited preset or CODESKYDIVE_PROVIDER); or the preset itself while its server
// answers (they installed and run it). Without any of those the configured provider is the name, so the run
// reports why that model failed.
import { DEFAULT_PROVIDER } from "../config.js";
import { livePlanner } from "./settings.js";

// The built-in local preset exactly as shipped (name, server and model), which the apps write into a fresh
// config: being there is not a choice. Any edit to it makes it the user's own.
export const isPreset = (p) => !!p && p.name === DEFAULT_PROVIDER.name && p.baseUrl === DEFAULT_PROVIDER.baseUrl && p.model === DEFAULT_PROVIDER.model;

// The planner the user set up themselves, or undefined.
export function ownPlanner(cfg, settings = {}, reach) {
  const known = (n) => n && cfg.providers?.some((x) => x.name === n && !x.realtime) ? n : undefined;
  const picked = known(settings.provider) ?? known(cfg.agent?.provider);
  if (picked) return picked;
  const p = cfg.provider;
  if (!p || p.realtime) return undefined;
  if (!isPreset(p) || cfg.explicitProvider) return p.name;
  reach?.refresh?.(p);
  return reach?.known?.(p) === true ? p.name : undefined;
}

export function plannerName(rt, settings = {}, reach) {
  const { cfg } = rt;
  const live = livePlanner(settings, cfg.providers);
  if (live) return live;
  return ownPlanner(cfg, settings, reach) ?? cfg.provider.name;
}
