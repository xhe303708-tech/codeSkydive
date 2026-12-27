// Async-local input authorization context for executors: `RunToolbox` opens a context per tool
// execution carrying the run's AbortSignal and an `authorize(request)` hook that asks the permission
// broker before any system (physical/foreground) input. Executors call `authorizeSystemInput`;
// when no authorizer is attached the persisted input policy (`systemInput` allow/deny/ask) decides.
import { AsyncLocalStorage } from "node:async_hooks";
import { abortError } from "../abort.js";
import { getInputPolicy } from "./input-policy.js";

const storage = new AsyncLocalStorage();

// Nested contexts inherit fields the inner call omits (Engine adds the signal around key presses
// inside RunToolbox's authorizer context), so only defined values override the outer context.
export function runWithInputContext(context = {}, fn) {
  const prev = storage.getStore() ?? null;
  const next = { ...(prev ?? {}) };
  for (const [key, value] of Object.entries(context ?? {})) {
    if (value !== undefined && value !== null) next[key] = value;
  }
  return storage.run(next, fn);
}

export function currentInputContext() { return storage.getStore() ?? null; }

// Policy fallback for callers without an authorizer (MCP/direct executor users). Legacy focus
// escape hatches keep working as an explicit override.
export function policyVerdict(env = process.env) {
  if (env.CODESKYDIVE_LEGACY_FOCUS === "1" || env.CODESKYDIVE_ALLOW_STEAL === "1" || env.CODESKYDIVE_BG_INPUT === "0") {
    return { allow: true, reason: "legacy focus override" };
  }
  const { systemInput } = getInputPolicy({ env });
  if (systemInput === "allow") return { allow: true, reason: "input policy systemInput=allow" };
  return {
    allow: false,
    reason: systemInput === "deny"
      ? "input policy denies system input (systemInput=deny)"
      : "systemInput is ask and no approver is attached (approve the run or set input policy systemInput=allow)",
  };
}

// Ask the async-local authorizer, else fall back to the persisted policy. Resolves
// `{ allow: true }` or `{ allow: false, reason }`; throws the signal's abort error when cancelled.
export async function authorizeSystemInput(request = {}) {
  const ctx = currentInputContext();
  const signal = request.signal ?? ctx?.signal ?? null;
  if (signal?.aborted) throw abortError(signal);
  if (ctx && typeof ctx.authorize === "function") {
    const verdict = await ctx.authorize({
      app: request.app ?? null,
      op: request.op ?? null,
      mode: request.mode ?? "system",
      reason: request.reason ?? "",
    });
    if (signal?.aborted) throw abortError(signal);
    if (verdict === true || verdict?.allow === true) return { allow: true };
    return { allow: false, reason: verdict?.reason ?? "system input was not approved" };
  }
  return policyVerdict(request.env);
}
