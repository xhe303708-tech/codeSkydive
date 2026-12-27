// Coordinate gestures for NativeExecutor: every click/drag/scroll binds its point to the frame
// token the caller measured on (never the mutable last-frame size when a token is given), derives
// the CDP pixel ratio from the same binding, and sends mark clicks to the helper together with the
// capture_id that produced the mark so the Windows helper can reject stale marks instead of
// resolving them to a different element in a newer frame. Input modes are enforced here for
// clicks: background never falls back, system authorizes first and skips CDP, auto tries
// background first and asks for authorization before the needs-focus fallback.
import { clickNote } from "../canvas-click.js";
import { actionResult, fromHelperReply } from "../../action-result.js";
import {
  callSignal, ensureSystemInput, isAbortFailure, legacyPhysical, physicalAllowed,
  resolveInputMode, systemInputRequired,
} from "../input-guard.js";

const normSize = (size) => {
  if (!size) return undefined;
  const [w, h] = Array.isArray(size) ? size : [size.width, size.height];
  if (!Number.isFinite(Number(w)) || !Number.isFinite(Number(h))) return undefined;
  return { width: Number(w), height: Number(h) };
};

export function tokenFor(tokens, opts = {}) {
  return opts.token ?? tokens?.get(opts.tokenId ?? opts.captureId) ?? null;
}

// Size + window a coordinate gesture is in. `opts.token` (or tokenId/captureId lookup) wins over
// the executor's mutable last-frame state. A token's width/height are the rendered image pixels
// the model saw; an explicit opts.size wins over both.
export function tokenBinding(tokens, opts = {}) {
  const tok = tokenFor(tokens, opts);
  if (!tok) return null;
  const size = normSize(opts.size) ?? { width: tok.width ?? tok.sourceWidth, height: tok.height ?? tok.sourceHeight };
  return { size, window: tok.hwnd ?? tok.window?.id ?? tok.window ?? undefined };
}

// Ratio that turns a target in the bound size space into window CSS pixels for CDP. Source physical
// px = target * sourceWidth / size.width; CSS px = source px / dpi; the helper's frame `scale` is
// dpi * contentWidth / sourceWidth, so CSS = target / (scale * size.width / contentWidth).
export function cdpScale(tok, boundSize, fallback) {
  const scale = Number(tok?.scale);
  const contentW = Number(tok?.contentWidth ?? tok?.width);
  const boundW = Number(boundSize?.width);
  if (Number.isFinite(scale) && scale > 0 && contentW > 0 && boundW > 0) return (scale * boundW) / contentW;
  return Number(fallback) > 0 ? Number(fallback) : 1;
}

// Capture id a mark click belongs to: an explicit captureId, else the id of the frame token the
// model answered on. Coordinate clicks carry it too; the helper only enforces it for marks.
export function markCaptureId(opts = {}, tok = null) {
  return opts.captureId ?? tok?.id ?? null;
}

export function clickMeta(r) {
  const effect = r?.effect ?? "unknown";
  return {
    via: r?.via ?? null,
    verified: r?.verified ?? (effect === "changed" ? true : false),
    effect,
    changedRatio: r?.changed_ratio ?? null,
    point: r?.point ?? null,
    note: r?.note ?? null,
  };
}

function callOpts(signal) { return signal ? { signal } : undefined; }

// Explicit window/pid/size/opId overrides (Cua snapshot calls) win over the frame-token binding.
function overrideBound(bound, opts = {}) {
  let out = bound;
  const size = normSize(opts.size);
  if (size) out = { ...out, size };
  if (opts.window != null) {
    const w = typeof opts.window === "object" ? (opts.window.id ?? opts.window.hwnd ?? opts.window.window) : opts.window;
    if (w != null) out = { ...out, window: w };
  }
  if (opts.pid != null) out = { ...out, pid: opts.pid };
  if (opts.opId != null) out = { ...out, opId: opts.opId };
  return out;
}

async function viaCdp(x, op, args, scale) {
  const ok = x.cdp ? await x.cdp.tryOp(op, args, { scale }) : null;
  if (ok && args.app) x.lastActions.set(args.app, actionResult({ effect: "unverifiable", route: "cdp" }));
  return ok;
}

export async function clickCall(x, app, target, opts = {}) {
  const resolved = await x.resolveApp(app, { probe: false });
  const tok = tokenFor(x.tokens, opts);
  const bound = overrideBound(tokenBinding(x.tokens, opts) ?? x.measured(resolved.app, target), opts);
  const mode = resolveInputMode(opts);
  const sig = callSignal(opts);
  const callO = callOpts(sig);
  const legacyPlain = opts.route == null && mode === "auto" && legacyPhysical(opts);
  // An explicit system request must not be silently rerouted through CDP; legacy plain clicks keep
  // their old CDP-first behavior.
  if (mode !== "system" && await viaCdp(x, "click", { app: resolved.app, target, button: opts.button, count: opts.count, modifiers: opts.modifiers }, cdpScale(tok, bound.size, x.scales.get(resolved.app)))) return "ok";
  const mark = target && typeof target === "object" && target.mark != null ? target.mark : opts.mark;
  const captureId = markCaptureId(opts, tok);
  const sendArgs = {
    app: resolved.app,
    ...(mark != null ? { mark } : { target }),
    ...(opts.button && { button: opts.button }),
    ...(opts.count && { count: opts.count }),
    ...(opts.holdMs != null && { hold_ms: opts.holdMs }),
    ...(opts.modifiers && { modifiers: opts.modifiers }),
    ...(opts.option != null && { option: opts.option }),
    ...(captureId && { capture_id: captureId }),
    ...(opts.route && { route: opts.route }),
    ...(opts.verify === false && { verify: false }),
    ...bound,
  };
  const finishClick = (r) => {
    x.lastActions.set(resolved.app, { ...fromHelperReply("click", r), ...clickMeta(r) });
    return clickNote(r, target);
  };
  const deferred = (e) => new Error(`click deferred: user keyboard/mouse is active or a game is in front (${e?.message ?? e})`);
  if (mode === "system" || legacyPlain) {
    if (mode === "system") await ensureSystemInput({ app: resolved.app, op: "click", mode, reason: "click explicitly requests system input", signal: sig });
    try { return finishClick(await x.op("click", mode === "system" ? { ...sendArgs, route: "physical" } : sendArgs, callO)); }
    catch (e) { if (isAbortFailure(e, sig)) throw e; if (/user-busy/i.test(e?.message ?? "")) throw deferred(e); throw e; }
  }
  if (mode === "background") {
    try { return finishClick(await x.op("click", { ...sendArgs, route: "background" }, callO)); }
    catch (e) {
      if (isAbortFailure(e, sig)) throw e;
      const msg = e?.message ?? String(e);
      if (/user-busy/i.test(msg)) throw deferred(e);
      if (/needs-focus/i.test(msg)) throw systemInputRequired("click", resolved.app, msg);
      throw e;
    }
  }
  // auto: background first, then idle guard + authorization, then the helper's auto (system) route.
  try { return finishClick(await x.op("click", { ...sendArgs, route: "background" }, callO)); }
  catch (e) {
    if (isAbortFailure(e, sig)) throw e;
    const msg = e?.message ?? String(e);
    if (/user-busy/i.test(msg)) throw deferred(e);
    if (!/needs-focus/i.test(msg)) throw e;
    const g = await physicalAllowed(x.client, { signal: sig });
    if (!g.ok) throw new Error(`click deferred without stealing mouse/focus: ${g.reason}`);
    await ensureSystemInput({ app: resolved.app, op: "click", mode: "auto", reason: "click background route needs focus", signal: sig });
    return finishClick(await x.op("click", { ...sendArgs, route: "auto" }, callO));
  }
}

export async function dragCall(x, app, from, to, opts = {}) {
  const tok = tokenFor(x.tokens, opts);
  const bound = overrideBound(tokenBinding(x.tokens, opts) ?? x.measured(app, from), opts);
  const mode = resolveInputMode(opts);
  const sig = callSignal(opts);
  const callO = callOpts(sig);
  const base = { app, from, to, ...(opts.modifiers && { modifiers: opts.modifiers }), ...bound, ...(opts.captureId && { capture_id: opts.captureId }) };
  if (mode === "system") {
    await ensureSystemInput({ app, op: "drag", mode, reason: "drag explicitly requests system input", signal: sig });
    await x.op("drag", { ...base, route: "physical" }, callO);
    return "ok";
  }
  if (await viaCdp(x, "drag", { app, from, to, modifiers: opts.modifiers }, cdpScale(tok, bound.size, x.scales.get(app)))) return "ok";
  if (mode === "background") {
    try { await x.op("drag", { ...base, route: "background" }, callO); }
    catch (e) {
      if (isAbortFailure(e, sig)) throw e;
      const msg = e?.message ?? String(e);
      if (/user-busy/i.test(msg)) throw new Error("drag deferred without stealing input: user keyboard/mouse is active or a game is in front");
      if (/needs-focus/i.test(msg)) throw systemInputRequired("drag", app, msg);
      throw e;
    }
    return "ok";
  }
  await x.opBackground("drag", base, undefined, { ...opts, signal: sig });
  return "ok";
}

export async function scrollCall(x, app, target, direction = "down", pages = 1, opts = {}) {
  const tok = tokenFor(x.tokens, opts);
  const bound = overrideBound(tokenBinding(x.tokens, opts) ?? x.measured(app, target), opts);
  const mode = resolveInputMode(opts);
  const sig = callSignal(opts);
  const callO = callOpts(sig);
  const base = { app, target, direction, pages, ...(opts.captureId && { capture_id: opts.captureId }), ...bound };
  if (mode === "system") {
    await ensureSystemInput({ app, op: "scroll", mode, reason: "scroll explicitly requests system input", signal: sig });
    await x.op("scroll", { ...base, route: "physical" }, callO);
    return "ok";
  }
  if (await viaCdp(x, "scroll", { app, target, direction, pages }, cdpScale(tok, bound.size, x.scales.get(app)))) return "ok";
  if (mode === "background") {
    try { await x.op("scroll", { ...base, route: "background" }, callO); }
    catch (e) {
      if (isAbortFailure(e, sig)) throw e;
      const msg = e?.message ?? String(e);
      if (/user-busy/i.test(msg)) throw new Error("scroll deferred without stealing input: user keyboard/mouse is active or a game is in front");
      if (/needs-focus/i.test(msg)) throw systemInputRequired("scroll", app, msg);
      throw e;
    }
    return "ok";
  }
  await x.op("scroll", base, callO);
  return "ok";
}
