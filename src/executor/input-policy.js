// Input-mode policy stored in `<stateDir>/input-policy.json`: `mode` chooses which input routes an
// operation may use (`auto`: background first with an approved system fallback, `background`: never
// physical/foreground, `system`: explicit approved physical input); `systemInput` decides whether
// system input must be approved, is allowed, or is denied when no run-scoped authorizer is attached.
// Reads tolerate missing/corrupt files and re-read on every call; writes are atomic.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { platform } from "../platform/index.js";

export const INPUT_MODES = ["auto", "background", "system"];
export const SYSTEM_INPUT_MODES = ["ask", "allow", "deny"];
export const DEFAULT_INPUT_POLICY = Object.freeze({ mode: "auto", systemInput: "ask" });

const MODE_ALIASES = {
  auto: "auto", background: "background", bg: "background", backgroundinput: "background",
  system: "system", physical: "system", systeminput: "system",
};
const SYSTEM_ALIASES = {
  ask: "ask", prompt: "ask", allow: "allow", allowed: "allow", deny: "deny", denied: "deny", block: "deny",
};
const keyOf = (value) => String(value ?? "").trim().toLowerCase().replace(/[-_\s]/g, "");

export function normalizeMode(value) { return MODE_ALIASES[keyOf(value)] ?? null; }
export function normalizeSystemInput(value) { return SYSTEM_ALIASES[keyOf(value)] ?? null; }
export const normalizeInputMode = normalizeMode;
export const normalizeSystemInputMode = normalizeSystemInput;

// Tolerant normalization: unknown/missing fields fall back to `base`, then to the defaults.
export function normalize(input = {}, base = DEFAULT_INPUT_POLICY) {
  const doc = input && typeof input === "object" ? input : {};
  const fallback = base && typeof base === "object" ? base : DEFAULT_INPUT_POLICY;
  return {
    mode: normalizeMode(doc.mode) ?? normalizeMode(fallback.mode) ?? DEFAULT_INPUT_POLICY.mode,
    systemInput: normalizeSystemInput(doc.systemInput) ?? normalizeSystemInput(fallback.systemInput) ?? DEFAULT_INPUT_POLICY.systemInput,
  };
}

export function inputPolicyFilePath({ stateDir, env = process.env } = {}) {
  let dir = stateDir ?? env.CODESKYDIVE_PERMISSION_STATE_DIR ?? env.OPENSKYDIVE_PERMISSION_STATE_DIR;
  if (!dir) { try { dir = platform.stateDir(); } catch { dir = "."; } }
  return join(dir, "input-policy.json");
}

// On-disk policy only (no env overrides); missing or corrupt content -> defaults.
export function readInputPolicyFile({ stateDir, env = process.env } = {}) {
  try {
    return normalize(JSON.parse(readFileSync(inputPolicyFilePath({ stateDir, env }), "utf8")));
  } catch { return { ...DEFAULT_INPUT_POLICY }; }
}

function envOverride(env, name) {
  const pick = (prefix) => {
    const v = env?.[`${prefix}${name}`];
    return v == null || String(v).trim() === "" ? null : v;
  };
  return pick("CODESKYDIVE_") ?? pick("OPENSKYDIVE_");
}

// Effective policy: valid env overrides win over the file, which wins over the defaults.
export function getInputPolicy({ stateDir, env = process.env } = {}) {
  const file = readInputPolicyFile({ stateDir, env });
  return {
    mode: normalizeMode(envOverride(env, "INPUT_MODE")) ?? file.mode,
    systemInput: normalizeSystemInput(envOverride(env, "SYSTEM_INPUT")) ?? file.systemInput,
  };
}

function badField(field, valid) {
  const e = new Error(`${field} must be one of ${valid.join(", ")}`);
  e.status = 400;
  e.extra = { valid };
  return e;
}

// Validate a partial patch and persist it atomically. Unknown fields are ignored; an empty patch or
// an invalid value throws an Error with `.status = 400`. Returns the stored policy.
export function setInputPolicy(patch = {}, { stateDir, env = process.env } = {}) {
  const doc = patch && typeof patch === "object" ? patch : {};
  const hasMode = doc.mode !== undefined, hasSystem = doc.systemInput !== undefined;
  if (!hasMode && !hasSystem) {
    const e = new Error("provide mode or systemInput");
    e.status = 400;
    throw e;
  }
  let mode, systemInput;
  if (hasMode) { mode = normalizeMode(doc.mode); if (!mode) throw badField("mode", INPUT_MODES); }
  if (hasSystem) { systemInput = normalizeSystemInput(doc.systemInput); if (!systemInput) throw badField("systemInput", SYSTEM_INPUT_MODES); }
  const file = inputPolicyFilePath({ stateDir, env });
  const current = readInputPolicyFile({ stateDir, env });
  const next = { mode: mode ?? current.mode, systemInput: systemInput ?? current.systemInput };
  mkdirSync(dirname(file), { recursive: true });
  const tmp = join(dirname(file), `input-policy.tmp.${process.pid}.${Date.now()}`);
  writeFileSync(tmp, `${JSON.stringify({ ...next, updatedAt: Date.now() }, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, file);
  return next;
}

export const get = getInputPolicy;
export const read = getInputPolicy;
export const set = setInputPolicy;
export const normalizeInputPolicy = normalize;
