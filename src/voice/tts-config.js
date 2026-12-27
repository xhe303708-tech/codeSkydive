// TTS preferences shared between the Node service and the WinUI app: <stateDir>/tts-settings.json
// (docs/windows-overhaul-plan.md section 4). Missing or malformed files fall back to defaults without
// throwing; every write goes through a temp file then rename (atomic-file.js). Read-only: the file schema
// belongs to this module; other modules read the resolved settings through readTtsSettings().
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { platform } from "../platform/index.js";
import { writeFileAtomic } from "../atomic-file.js";

export const TTS_ENGINES = ["auto", "local", "system", "cloud"];
export const SPEAK_MODES = ["off", "final", "steps"];

export const DEFAULT_TTS_SETTINGS = {
  engine: "auto",
  voice: "",
  rate: 1.0,
  speakMode: "final",
  modelId: "melo-zh-en",
  cloudModel: "tts-1",
  speakApprovals: true,
};

const MIN_RATE = 0.5;
const MAX_RATE = 2.0;

const clampRate = (value) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULT_TTS_SETTINGS.rate;
  return Math.min(MAX_RATE, Math.max(MIN_RATE, n));
};

/**
 * Validates and coerces a raw settings object against the schema. Unknown fields are dropped; invalid
 * enum values fall back to the default.
 */
export function normalizeTtsSettings(raw) {
  const s = { ...DEFAULT_TTS_SETTINGS };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return s;
  if (TTS_ENGINES.includes(raw.engine)) s.engine = raw.engine;
  if (typeof raw.voice === "string") s.voice = raw.voice;
  s.rate = clampRate(raw.rate);
  if (SPEAK_MODES.includes(raw.speakMode)) s.speakMode = raw.speakMode;
  if (typeof raw.modelId === "string" && raw.modelId.trim()) s.modelId = raw.modelId.trim();
  if (typeof raw.cloudModel === "string" && raw.cloudModel.trim()) s.cloudModel = raw.cloudModel.trim();
  if (typeof raw.speakApprovals === "boolean") s.speakApprovals = raw.speakApprovals;
  return s;
}

const settingsPath = ({ stateDir } = {}) => join(stateDir ?? platform.stateDir(), "tts-settings.json");

/**
 * Reads the saved TTS settings, merging defaults over a missing or malformed file.
 * @param {{ stateDir?: string }} [options] explicit state dir (tests pass a temp dir; the service uses
 *   platform.stateDir()).
 */
export function readTtsSettings({ stateDir } = {}) {
  const file = settingsPath({ stateDir });
  let raw = null;
  try {
    if (existsSync(file)) raw = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    raw = null;
  }
  return normalizeTtsSettings(raw);
}

/**
 * Merges a patch into the saved settings and writes the file atomically.
 * @param {Partial<typeof DEFAULT_TTS_SETTINGS>} patch
 * @param {{ stateDir?: string }} [options]
 */
export function writeTtsSettings(patch, { stateDir } = {}) {
  const current = readTtsSettings({ stateDir });
  const merged = normalizeTtsSettings({ ...current, ...(patch && typeof patch === "object" && !Array.isArray(patch) ? patch : {}) });
  writeFileAtomic(settingsPath({ stateDir }), `${JSON.stringify(merged, null, 2)}\n`);
  return merged;
}

/** The model folder under the voice dir (used by the catalog and the local engine). */
export function voiceDirFor({ voiceDir, stateDir } = {}) {
  return voiceDir ?? process.env.CODESKYDIVE_VOICE_DIR ?? join(stateDir ?? platform.stateDir(), "voice");
}

/** Lists the files in a folder, tolerating a missing dir. */
export function listDirSafe(dir) {
  try { return readdirSync(dir); } catch { return []; }
}
