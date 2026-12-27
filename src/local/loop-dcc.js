// Agent-loop side of the local-first policy: the persisted planning mode (the same `packs.json`
// that `/local-packs/settings` writes) and a per-run Device-Cloud Collaboration gate placed in
// front of every planner turn. Loopback planners (a local llama-server) stay local and are never
// gated; `local-only` blocks non-local planners so no screenshot leaves the PC.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { platform } from "../platform/index.js";
import { createDccPolicy, MODES } from "./dcc.js";

const DEFAULT_MODE = "dcc-hybrid";
const LOCAL_URL = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/i;

export function packsSettingsFile() {
  return process.env.CODESKYDIVE_PACKS_FILE || join(platform.stateDir(), "modelpacks", "packs.json");
}

export function readPackSettings(file = packsSettingsFile()) {
  try {
    if (!existsSync(file)) return {};
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch { return {}; }
}

export function planningMode(file = packsSettingsFile()) {
  const mode = readPackSettings(file).mode;
  return MODES.includes(mode) ? mode : DEFAULT_MODE;
}

export function isLocalBrain(brain) {
  return LOCAL_URL.test(String(brain?.baseUrl ?? ""));
}

/**
 * DCC gate for one run. `refresh()` re-reads the persisted mode so a change in Settings › Local AI
 * applies on the next turn; `gateFor(brain)` returns a refusal string when the turn must not leave
 * the PC, else null.
 */
export function runDccPolicy({ log = () => {}, file } = {}) {
  let mode = planningMode(file);
  const policy = createDccPolicy({ getMode: () => mode, log });
  return {
    policy,
    getMode: () => mode,
    refresh() { mode = planningMode(file); return mode; },
    gateFor(brain) {
      if (isLocalBrain(brain)) return null;
      const gate = policy.beforeCloudRequest({});
      if (gate.allow) return null;
      return /local-only/.test(gate.reason ?? "")
        ? "Local-only mode is on: the cloud planner is disabled so no screenshot leaves this PC. Switch the planning mode in Settings › Local AI (or connect a local planner) to continue."
        : `Privacy guard blocked this cloud request: ${gate.reason}`;
    },
  };
}