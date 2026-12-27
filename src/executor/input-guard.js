// Non-interference guard and input-mode boundary for physical fallback: `physicalAllowed` checks the
// native helper's `idle_state` (GetLastInputInfo + foreground process image) before physical
// mouse/keyboard. `resolveInputMode` separates background-only from explicit/auto system input, and
// `ensureSystemInput` asks the async-local authorizer (or the persisted input policy when none is
// attached) before any system input is dispatched.
import { abortError } from "../abort.js";
import { authorizeSystemInput, currentInputContext } from "./input-context.js";
import { getInputPolicy, normalizeMode } from "./input-policy.js";

const CACHE = new WeakMap();

/// Pure decision from an `idle_state` reply (or missing reply when helper predates it).
export function decidePhysicalAllowed(state, { nowMs, quietMs = 300 } = {}) {
  if (!state || typeof state !== "object") return { ok: true, reason: "idle_state unavailable" };
  if (state.game_foreground) return { ok: false, reason: `game ${state.game_foreground} is in the foreground` };
  const idle = Number(state.idle_ms);
  if (state.busy === true || (Number.isFinite(idle) && idle < quietMs)) {
    const ago = Number.isFinite(idle) ? `${Math.round(idle)} ms ago` : "active now";
    return { ok: false, reason: `user keyboard/mouse is active (${ago})` };
  }
  return { ok: true, reason: "user idle and no game in foreground" };
}

// True for aborts/cancels from the helper client or the caller's signal: never swallow them or fall
// back to another delivery route after cancellation.
export function isAbortFailure(error, signal) {
  if (signal?.aborted) return true;
  const code = error?.code;
  if (code === "ECANCELED" || code === "ECOREABORT" || code === "ABORT_ERR" || error?.name === "AbortError") return true;
  return /\b(aborted|cancelled|canceled)\b/i.test(String(error?.message ?? ""));
}

export function legacyFocusEnv(env = process.env) {
  return env.CODESKYDIVE_LEGACY_FOCUS === "1" || env.CODESKYDIVE_BG_INPUT === "0" || env.CODESKYDIVE_ALLOW_STEAL === "1";
}

/// Cached (default 200 ms) helper probe; fail-open on transport/unknown-op errors so offline fakes
/// and older helpers keep working; abort errors propagate instead of failing open.
export async function physicalAllowed(client, { now = () => Date.now(), ttlMs = 200, env = process.env, signal } = {}) {
  if (signal?.aborted) throw abortError(signal);
  if (env.CODESKYDIVE_LEGACY_FOCUS === "1" || env.CODESKYDIVE_ALLOW_STEAL === "1") return { ok: true, reason: "override env" };
  const cacheable = client && (typeof client === "object" || typeof client === "function");
  if (cacheable) {
    const hit = CACHE.get(client);
    if (hit && now() - hit.at < ttlMs) return hit.res;
  }
  let res;
  try {
    const r = await client.call("idle_state", {}, { timeoutMs: 600, launch: false, ...(signal && { signal }) });
    res = decidePhysicalAllowed(r, { quietMs: Number(env.CODESKYDIVE_IDLE_GUARD_MS) > 0 ? Number(env.CODESKYDIVE_IDLE_GUARD_MS) : 300 });
  } catch (e) {
    if (isAbortFailure(e, signal)) throw e;
    res = { ok: true, reason: "idle_state call failed; helper unavailable" };
  }
  if (cacheable) CACHE.set(client, { at: now(), res });
  return res;
}

// --- Input modes and authorization -----------------------------------------

// Per-call override: opts.input / opts.mode ("auto" | "background" | "system"),
// opts.useSystemInput === true (system) and route:"physical" (system). Invalid values throw.
export function explicitInputMode(opts = {}) {
  const raw = opts?.input ?? opts?.mode;
  if (raw != null) {
    const mode = normalizeMode(raw);
    if (!mode) {
      const e = new Error(`invalid input mode ${JSON.stringify(raw)}: use auto, background or system`);
      e.code = "invalid-args";
      throw e;
    }
    return mode;
  }
  if (opts?.useSystemInput === true) return "system";
  if (opts?.route === "physical") return "system";
  return null;
}

// Effective mode for one call: explicit override, then an enclosing Engine/key input context
// (Engine forwards its hooks through runWithInputContext), then the persisted/env policy.
export function resolveInputMode(opts = {}, { env = process.env } = {}) {
  const explicit = explicitInputMode(opts);
  if (explicit) return explicit;
  const ctx = currentInputContext();
  if (ctx) {
    const fromCtx = explicitInputMode({ input: ctx.input, mode: ctx.mode, useSystemInput: ctx.useSystemInput });
    if (fromCtx) return fromCtx;
  }
  return getInputPolicy({ env }).mode;
}

// Signal attached to the call directly or by an enclosing input context.
export function callSignal(opts = {}) { return opts?.signal ?? currentInputContext()?.signal ?? undefined; }

// Legacy focus escape hatches keep the old physical-first behavior only when no explicit mode and
// no persisted non-auto mode says otherwise.
export function legacyPhysical(opts = {}, { env = process.env } = {}) {
  if (explicitInputMode(opts) != null) return false;
  const ctx = currentInputContext();
  if (ctx && explicitInputMode({ input: ctx.input, mode: ctx.mode, useSystemInput: ctx.useSystemInput }) != null) return false;
  return legacyFocusEnv(env) && getInputPolicy({ env }).mode === "auto";
}

export function systemInputRequired(op, app, detail = "") {
  const why = detail ? ` (${String(detail).replace(/^native \w+: /, "")})` : "";
  const e = new Error(`system-input-required: ${op} on ${app || "the app"} needs system mouse/keyboard or foreground control${why}; use background mode or grant system input (approve the run, or set input policy systemInput=allow)`);
  e.code = "system-input-required";
  e.name = "SystemInputRequiredError";
  return e;
}

export function inputDeniedError(op, app, reason = "") {
  const why = reason ? ` (${reason})` : "";
  const e = new Error(`input-denied: system input for ${op} on ${app || "the app"} was not approved${why}; system-input-required to proceed`);
  e.code = "input-denied";
  e.name = "InputDeniedError";
  return e;
}

// Request authorization before system input is dispatched. Resolves when approved; throws an
// abort error when cancelled and `input-denied` (mentioning system-input-required) when refused.
export async function ensureSystemInput({ app, op, mode = "system", reason = "", signal, env } = {}) {
  const sig = signal ?? currentInputContext()?.signal;
  if (sig?.aborted) throw abortError(sig);
  let verdict;
  try { verdict = await authorizeSystemInput({ app, op, mode, reason, signal: sig, env }); }
  catch (e) { if (isAbortFailure(e, sig)) throw e; throw inputDeniedError(op, app, e?.message ?? String(e)); }
  if (sig?.aborted) throw abortError(sig);
  if (verdict?.allow === true) return { allow: true };
  throw inputDeniedError(op, app, verdict?.reason ?? "not allowed");
}

// Binding fields forwarded for type/key requests (window/pid/size/capture_id/opId when supplied).
export function bindingArgs(opts = {}) {
  const win = opts?.window && typeof opts.window === "object" ? (opts.window.id ?? opts.window.hwnd ?? opts.window.window) : opts?.window;
  const raw = opts?.size;
  const [w, h] = Array.isArray(raw) ? raw : raw ? [raw.width, raw.height] : [];
  const size = Number.isFinite(Number(w)) && Number.isFinite(Number(h)) && raw != null ? { width: Number(w), height: Number(h) } : null;
  return {
    ...(win != null && { window: win }),
    ...(opts?.pid != null && { pid: opts.pid }),
    ...(size && { size }),
    ...(opts?.captureId != null && { capture_id: opts.captureId }),
    ...(opts?.opId != null && { opId: opts.opId }),
  };
}
