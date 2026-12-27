// Process-wide shared `ModelPackManager` so the HTTP routes, the agent's local-first grounding and
// idle VRAM release all manage ONE llama-server process and ONE download-job table.
import { join } from "node:path";
import { platform } from "../platform/index.js";
import { ModelPackManager } from "./manager.js";
import { makeRuntimeExtractImpl } from "./runtime-pack.js";

export function defaultPacksSettingsFile() {
  return process.env.CODESKYDIVE_PACKS_FILE || join(platform.stateDir(), "modelpacks", "packs.json");
}

let shared = null;

export function getPackManager({ log, settingsFile } = {}) {
  if (!shared) {
    shared = new ModelPackManager({
      settingsFile: settingsFile ?? defaultPacksSettingsFile(),
      extractImpl: makeRuntimeExtractImpl(),
      ...(log && { log }),
    });
  }
  return shared;
}
