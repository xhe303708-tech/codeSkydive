// Plan engine: one request runs a whole intent (clicks, typing, vision clicks, waits) on the
// local machine, so an agent spends one model turn per intent instead of one per action.
// Waits poll locally (AX text, frame hash, or the vision model), never through the agent.
// Optional hooks: `signal` (AbortSignal) stops a plan between steps, between chunks of long
// actions (typing, multi-page scrolls, strokes, draw), inside waits and in-flight vision calls;
// `onStep({app, action, point, size, label})` fires just before each action runs, with the
// target in frame pixels when the step has one (the HUD's cursor companion moves there).
import { shiftStep } from "./shift.js"; import { stateFor } from "./state.js";
import { highRiskRefusal, keyboardRefusal, needsFront } from "./keyguard.js";
import { canFront, frontPlan } from "./frontplan.js";
import { fillStep } from "./sheet.js";
import { isSheetStep, sheetStep } from "./sheetwrite.js";
import { isQuitStep, quitStep } from "./quit.js";
import { isJianyingStep, jianyingStep } from "./jianying/step.js";
import { elementTargets, modifiersOf, penLines } from "./stepargs.js";
import { smoothLines } from "./smooth.js";
import { canvasOf, fitLines } from "./canvas.js";
import { pressKey } from "./keyrepeat.js"; import { runWithInputContext } from "./executor/input-context.js";
import { resultForStep, resultForError, summarizeEffects } from "./action-result.js";
import { checkChatTyping } from "./chatguard.js";
import { checkSecureTyping, fillPassword } from "./secrets/index.js";
import { checkAbort, raceAbort } from "./abort.js";
import { until } from "./wait.js";
import { approachOnly } from "./action-speed.js";
import { locateLocalFirst } from "./local/ground-local.js";

export { penLines };
const q = (v) => JSON.stringify(v);
const DREW_NOTHING = (app, n) => `posted ${n} stroke segment(s) with the real mouse, but nothing changed in ${app}'s window: no drawing tool was active. Choose the pen first and check it on a screenshot; when the drawing or markup button is not in the toolbar, the window is too narrow for it: open the toolbar's overflow pop-up at its right end, or use the app's menu bar`;
// Warm executor kernel overhead is ~3-13 ms/call; 12 code points per chunk keeps overhead
// small while letting a voice or typed correction cut in within ~150-300 ms.
export const DEFAULT_TYPE_CHUNK_SIZE = 12;

function preview(text) { const chars = Array.from(text); return q(chars.length <= 40 ? text : `${chars.slice(0, 18).join("")}…${chars.slice(-18).join("")}`); }

// A step for a result: draw and strokes steps carry hundreds of points, so they are counted instead.
const brief = (step) => ("draw" in step || "strokes" in step ? { ["draw" in step ? "draw" : "strokes"]: `${(step.draw ?? step.strokes)?.length ?? 0} stroke(s)` } : step);
// Per-call input overrides forwarded from Engine hooks to the executor (signal is forwarded too).
const inputHooks = (hooks = {}) => ({
  ...(hooks.input != null && { input: hooks.input }), ...(hooks.mode != null && { mode: hooks.mode }),
  ...(hooks.useSystemInput != null && { useSystemInput: hooks.useSystemInput }),
});

export class Engine {
  constructor(executor, vision, { pollMs = 250, typeChunkSize = DEFAULT_TYPE_CHUNK_SIZE } = {}) {
    this.x = executor;
    this.vision = vision;
    this.pollMs = pollMs;
    this.typeChunkSize = Math.max(1, typeChunkSize);
    // app -> the AX text its last ax wait read. Per app: plans on different apps run at once.
    this.lastDumps = new Map();
  }

  async typeText(app, text, signal, input = {}) {
    const chars = Array.from(text);
    if (chars.length === 0) return "typed";
    let typed = 0;
    let landed = "";
    for (let i = 0; i < chars.length; i += this.typeChunkSize) {
      if (signal?.aborted) {
        if (typed === 0) checkAbort(signal);
        throw new Error(`interrupted after typing ${typed} of ${chars.length} characters (${preview(landed)})`);
      }
      const chunk = chars.slice(i, i + this.typeChunkSize).join("");
      // A chunk that fails after others landed says what landed, so the caller types only the rest (from the field's end).
      try { await this.x.type(app, chunk, { ...input, ...(signal && { signal }) }); } catch (e) { if (typed === 0) throw e; throw new Error(`${e.message}; only ${typed} of ${chars.length} characters were typed (${preview(landed)}): observe the field, then type the rest, from ${preview(chars.slice(typed, typed + 12).join(""))}`); }
      typed += Math.min(this.typeChunkSize, chars.length - i);
      landed += chunk;
    }
    return "typed";
  }

  async scrollPages(app, target, direction, pages, signal, gesture = {}) {
    if (!(pages > 1)) {
      await this.x.scroll(app, target, direction, pages, gesture);
      return "scrolled";
    }
    let done = 0;
    while (done < pages) {
      if (signal?.aborted) {
        if (done === 0) checkAbort(signal);
        throw new Error(`interrupted after scrolling ${done} of ${pages} pages ${direction}`);
      }
      const step = Math.min(1, +(pages - done).toFixed(6));
      await this.x.scroll(app, target, direction, step, gesture);
      done = +(done + step).toFixed(6);
    }
    return "scrolled";
  }

  async drawStrokes(app, lines, signal) {
    const total = lines.reduce((n, l) => n + l.length - 1, 0);
    let done = 0;
    for (const line of lines) {
      if (signal?.aborted) {
        if (done === 0) checkAbort(signal);
        throw new Error(`interrupted after drawing ${done} of ${total} segment(s)`);
      }
      done += Number(await runWithInputContext({ signal }, () => this.x.strokes(app, [line])));
    }
    return `drew ${done} segment(s)`;
  }
  async act(app, step, located, hooks = {}) {
    const sig = hooks.signal, baseOpts = { ...inputHooks(hooks), ...(sig && { signal: sig }) };
    this.lastPoints ??= new Map();
    const frameSize = hooks.size ?? this.x.lastSize?.(app) ?? null;
    const on = (action, point, size, label) => hooks.onStep?.({ app, action, point, size, label, ...(step.count != null && { count: step.count }), ...(step.hold_ms != null && { hold_ms: step.hold_ms }), ...(step.drag?.to && { to: step.drag.to }) });
    // HUD step hints never delay input: resolveStep may call the helper (elementCentre), so click
    // events fire without awaiting them and rejections are swallowed.
    const hint = (action, point, size, label) => {
      if (typeof hooks.onStep !== "function") return;
      try {
        const pending = hooks.onStep({ app, action, point, size, label });
        if (pending && typeof pending.catch === "function") pending.catch(() => {});
      } catch { /* visual hint only */ }
    };
    if (isQuitStep(step, this.x)) { checkAbort(sig); return quitStep(this.x, app, on); }
    if ("click" in step) {
      const t = await (hooks.target ?? elementTargets(this.x, app))(step.click);
      // The cursor glide is a visual hint, never a gate on input: record the target and emit the
      // approach without awaiting its HUD work or sleeping (DSH P1). Dispatch stays immediate.
      if (Array.isArray(t)) approachOnly(this, app, t);
      if (typeof hooks.onApproach === "function" && Array.isArray(t)) {
        try {
          const hint = hooks.onApproach({ app, action: "approach", point: t, size: frameSize, approach: true });
          if (hint && typeof hint.catch === "function") hint.catch(() => {});
        } catch { /* visual hint only: never blocks or fails the click */ }
      }
      await Promise.resolve(on("click", Array.isArray(t) ? t : null, Array.isArray(t) ? frameSize : null, Array.isArray(t) ? undefined : `element ${t}`)).catch(() => {});
      checkAbort(sig);
      if (step.hold_ms != null && !(Number.isFinite(step.hold_ms) && step.hold_ms >= 0 && step.hold_ms <= 5000)) throw new Error("hold_ms must be 0-5000");
      if (step.option != null && (typeof step.option !== "string" || Array.isArray(t))) throw new Error("option takes the title of a menu item, with an element index of a pop-up or menu button");
      if (step.count != null && ![1, 2].includes(step.count)) throw new Error("count must be 1 or 2");
      const opts = { ...baseOpts, ...(step.count === 2 && { count: 2 }), ...(step.hold_ms != null && { holdMs: step.hold_ms }), ...(modifiersOf(step) && { modifiers: modifiersOf(step) }), ...(step.option != null && { option: step.option }), ...(hooks.captureId && { captureId: hooks.captureId }), ...(hooks.size && { size: hooks.size }), ...(hooks.token && { token: hooks.token }), ...(hooks.tokenId && { tokenId: hooks.tokenId }) };
      const r = await this.x.click(app, t, Object.keys(opts).length ? opts : undefined);
      return typeof r === "string" && r.startsWith("clicked; ") ? r : "clicked";
    }
    if ("type" in step) { const p = this.lastPoints.get(app) ?? null; await on("type", p, p ? frameSize : null, step.type); checkAbort(sig); await checkChatTyping(this, app, step, sig); await checkSecureTyping(this.x, app); return this.typeText(app, step.type, sig, inputHooks(hooks)); }
    if ("fill_password" in step) { await on("fill_password", null, null, "••••"); checkAbort(sig); return fillPassword(this.x, app, step.fill_password ?? {}); } // never shown, logged or traced (secrets/)
    if ("key" in step) { const p = this.lastPoints.get(app) ?? null; await on("key", p, p ? frameSize : null, step.key); checkAbort(sig); return runWithInputContext({ signal: sig, ...inputHooks(hooks) }, () => pressKey(this.x, app, step.key, step.repeat ?? 1, sig)); }
    if ("scroll" in step) {
      const { direction, pages } = step.scroll;
      const target = await (hooks.target ?? elementTargets(this.x, app))(step.scroll.target);
      await on("scroll", Array.isArray(target) ? target : null, Array.isArray(target) ? frameSize : null, direction);
      checkAbort(sig);
      return this.scrollPages(app, target, direction, pages, sig, {
        ...baseOpts, ...(hooks.size && { size: hooks.size }), ...(hooks.token && { token: hooks.token }),
        ...(hooks.tokenId && { tokenId: hooks.tokenId }), ...(hooks.captureId && { captureId: hooks.captureId }),
      });
    }
    if ("drag" in step) {
      const { from, to } = step.drag;
      await on("drag", from, frameSize, "drag");
      checkAbort(sig);
      await this.x.drag(app, from, to, {
        ...baseOpts, ...(modifiersOf(step) && { modifiers: modifiersOf(step) }),
        ...(hooks.size && { size: hooks.size }), ...(hooks.token && { token: hooks.token }),
        ...(hooks.tokenId && { tokenId: hooks.tokenId }), ...(hooks.captureId && { captureId: hooks.captureId }),
      });
      return "dragged";
    }
    if ("strokes" in step) {
      const lines = step.strokes.filter((l) => Array.isArray(l) && l.length > 1);
      await on("drag", lines[0]?.[0] ?? null, frameSize, `${lines.length} stroke(s)`);
      checkAbort(sig);
      return this.drawStrokes(app, lines, sig);
    }
    if ("draw" in step) {
      const lines = penLines(step.draw);
      await on("draw", lines[0][0], frameSize, `${lines.length} stroke(s)`);
      checkAbort(sig);
      if (!this.x.drawFront) throw new Error("drawing is not available in this codeSkydive service; nothing was drawn");
      const fit = fitLines(lines, await canvasOf(this.x, app)); // a figure past the canvas edge moves inside (canvas.js)
      const before = await this.x.hash?.(app).catch(() => null);
      const r = await this.x.drawFront(app, smoothLines(fit.lines), sig); // round curves (smooth.js)
      const n = typeof r === "number" ? r : r.segments;
      // Strokes with no drawing tool active (the pen not chosen, or its button hidden) change nothing.
      if (before != null && n > 0 && (await this.x.hash(app).catch(() => null)) === before) throw new Error(DREW_NOTHING(app, n));
      return `drew ${n} segment(s) with the real mouse${r.where ? ` (${r.where})` : ""}; ${app} was in front while drawing${fit.note ? `; ${fit.note}` : ""}`;
    }
    if ("shift" in step) { checkAbort(sig); return shiftStep(this.x, app, { ...step.shift, ...(step.modifiers && { modifiers: modifiersOf(step) }) }, { signal: sig, onStep: hooks.onStep, maxWidth: hooks.maxWidth }); }
    if ("locate_click" in step) {
      let r = located;
      if (!r) {
        const local = await locateLocalFirst({ x: this.x, app, description: step.locate_click, signal: sig }).catch(() => null);
        if (local?.error) throw new Error(local.error);
        if (local?.point) {
          checkAbort(sig);
          const tok = local.token ?? null, locSize = tok?.sourceWidth && tok?.sourceHeight ? { width: tok.sourceWidth, height: tok.sourceHeight } : null;
            await Promise.resolve(on("click", local.point, locSize, step.locate_click)).catch(() => {});
          if (local.markId != null) {
            await this.x.click(app, { mark: local.markId }, { ...baseOpts, ...(locSize && { size: locSize }), ...(tok?.id && { tokenId: tok.id, token: tok }) });
            return `clicked mark #${local.markId} (${q(local.point)}) locally via ${local.via ?? "local"} in ${local.ms ?? 0} ms`;
          }
          await this.x.click(app, local.point, { ...baseOpts, ...(locSize && { size: locSize }), ...(tok?.id && { tokenId: tok.id, token: tok }) });
          return `clicked ${q(local.point)} locally via ${local.via ?? "local"} in ${local.ms ?? 0} ms`;
        }
        const frame = await this.x.frame(app);
        checkAbort(sig);
        r = await raceAbort(this.vision.locate(frame, step.locate_click, { signal: sig }), sig).catch((err) => {
          // A network error here is the vision model being unreachable, not the target being absent.
          if (/fetch failed|ECONNREFUSED|ENOTFOUND/.test(err.message)) throw new Error(`locate_click needs the local vision model, which is unreachable (${err.message}): click an AX index or [x, y] pixels of your screenshot instead`);
          throw err;
        });
      }
      if (!r.point) throw new Error(`vision could not place "${step.locate_click}" (${r.raw})`);
      checkAbort(sig);
      const freshTok = this.x.lastToken?.(app) ?? null;
      const locSize = r.size ?? (freshTok?.sourceWidth && freshTok?.sourceHeight ? { width: freshTok.sourceWidth, height: freshTok.sourceHeight } : null);
      await Promise.resolve(on("click", r.point, locSize, step.locate_click)).catch(() => {});
      checkAbort(sig);
      const locOpts = { ...baseOpts, ...(locSize && { size: locSize }), ...(freshTok?.id && { tokenId: freshTok.id, token: freshTok }) };
      await this.x.click(app, r.point, locOpts);
      return `clicked ${q(r.point)} from vision in ${r.ms} ms${r.aborted ? " (stream stopped early)" : ""}`;
    }
    if ("fill" in step) { checkAbort(sig); return fillStep(app, step.fill, { signal: sig, onStep: on }); }
    if (isJianyingStep(step)) { checkAbort(sig); return jianyingStep(this.x, app, step, { signal: sig, onStep: hooks.onStep, maxWidth: hooks.maxWidth }); }
    if (isSheetStep(step)) { checkAbort(sig); return sheetStep(app, step, { signal: sig, onStep: on, frame: () => this.x.windowFrame?.(app) }); }
    throw new Error(`unknown step ${q(step)}`);
  }

  // Kept on the class for callers of the old API; the wait implementation lives in wait.js.
  until(app, cond, baseline, timeoutMs, signal) { return until(this, app, cond, baseline, timeoutMs, signal); }

  // With static_layout, consecutive locate_click steps are grounded on one frame: in one model
  // call when the vision provider supports it, otherwise in parallel.
  async prelocate(app, steps, i, signal) {
    let j = i;
    while (j < steps.length && "locate_click" in steps[j]) j++;
    if (j - i < 2) return [];
    const frame = await this.x.frame(app);
    checkAbort(signal);
    return raceAbort(this.vision.locateMany(frame, steps.slice(i, j).map((s) => s.locate_click), this.vision.multi, { signal }), signal);
  }

  // state: "full" (default, the AX tree after the plan), "none", or "a|b" (only the tree lines that
  // contain one of the substrings). max_width caps the screenshot's width. timing splits total_ms.
  async plan(args, hooks = {}) {
    const { app, steps = [], until, timeout_ms = 8000, screenshot = false, static_layout = false, state: stateMode, max_width, compact = false } = args;
    const t0 = Date.now();
    this.lastDumps.delete(app);
    const all = [...steps, ...(until ? [{ wait: until }] : [])];
    // A screen_changed wait compares with the screen just before the action it follows. Hash only
    // then: one hash per action that a screen wait actually needs, not one before every step.
    const hashBefore = new Set();
    for (let i = 1; i < all.length; i++) if (all[i].wait?.screen_changed && !all[i - 1].wait) hashBefore.add(i - 1);
    const events = [];
    let baseline = null, failed = null, pre = [], waitMs = 0; // waitMs: time in wait steps, part of steps_ms
    const target = elementTargets(this.x, app, args.capture_id ?? null);
    // High-risk apps take no input at all; WeChat takes it only in the foreground (frontplan.js). Either refuses the plan before any step runs.
    const refused = (await highRiskRefusal(app, all, this.x)) ?? keyboardRefusal(app, all, { front: this.front || canFront(this.x), window: args.window });
    if (!refused && !this.front && canFront(this.x) && needsFront(app, all)) return frontPlan(this, args, hooks);
    if (refused) {
      failed = { ...refused, step: brief(all[refused.i]), aborted: false };
      events.push({ i: refused.i, step: q(all[refused.i]).slice(0, 120), ms: 0, note: `REFUSED: ${refused.error}`, ...resultForError(refused.error, { refused: true }) });
    }
    for (const [i, step] of (refused ? [] : all.entries())) {
      const s0 = Date.now();
      try {
        checkAbort(hooks.signal);
        let note;
        if (step.wait) {
          // Consecutive waits or a plan that opens with one have no action to measure from: take the
          // baseline now, so the wait only ever succeeds on a change after this point.
          if (step.wait.screen_changed && (i === 0 || all[i - 1].wait)) baseline = await this.x.hash(app);
          note = await this.until(app, step.wait, baseline, step.timeout_ms ?? timeout_ms, hooks.signal);
        } else {
          if (hashBefore.has(i)) baseline = await this.x.hash(app);
          if (static_layout && "locate_click" in step && pre.length === 0) pre = await this.prelocate(app, all, i, hooks.signal);
          note = await this.act(app, step, "locate_click" in step ? pre.shift() : undefined, { ...hooks, maxWidth: max_width, target, captureId: args.capture_id ?? null });
        }
        const ar = resultForStep(step, note, step.wait ? null : this.x.takeLastAction?.(app));
        events.push({ i, step: q(step).slice(0, 120), ms: Date.now() - s0, note, ...ar }); if (step.wait) waitMs += Date.now() - s0;
      } catch (e) {
        const abortedStep = !!hooks.signal?.aborted;
        const elevated = e?.code === "ELEVATED_TARGET" || e?.elevated === true;
        failed = { i, error: e.message, step: brief(step), aborted: abortedStep, ...((e?.code || e?.elevated) && { code: e?.code ?? "ELEVATED_TARGET" }), ...(elevated && { elevated: true }) };
        events.push({ i, step: q(step).slice(0, 120), ms: Date.now() - s0, note: `FAILED: ${e.message}`, ...resultForError(e, { aborted: abortedStep }) });
        break;
      }
    }
    const aborted = !!hooks.signal?.aborted, t1 = Date.now(), last = all.at(-1);
    const fresh = !failed && last?.wait && ("ax_contains" in last.wait || "ax_absent" in last.wait) ? (this.lastDumps.get(app) ?? null) : null;
    const gone = !failed && all.some((s) => isQuitStep(s, this.x)) && this.x.quits?.since(app) != null, skipState = !failed && hooks.skipState?.();
    this.lastDumps.delete(app);
    const needState = !aborted && !gone && !skipState, needImage = !aborted && !gone && (screenshot || failed);
    // Always JPEG (encoded natively in the helper): full-res PNGs (~1.5 MB) cause hosted vision turns
    // to stall 40-60 s and time out with HTTP 504; JPEG cuts the payload by ~90% at identical geometry.
    const imageOpts = { ...(max_width && { maxWidth: max_width }), format: "jpeg", quality: 0.72 };
    let stateMs = 0, imageMs = 0;
    const [state, image] = await Promise.all([
      needState ? stateFor(this.x, app, stateMode, fresh, compact).catch((e) => `AX state unavailable after action: ${e.message}`).then((s) => ((stateMs = Date.now() - t1), s)) : Promise.resolve(aborted || skipState ? "" : `${app} is no longer running`),
      needImage ? this.x.frame(app, Object.keys(imageOpts).length ? imageOpts : undefined).catch(() => null).then((im) => ((imageMs = Date.now() - t1), im)) : Promise.resolve(null),
    ]);
    const timing = { steps_ms: t1 - t0, wait_ms: waitMs, state_ms: stateMs, image_ms: imageMs };
    const captureId = this.x.lastCaptureId?.(app) ?? null;
    return { ok: !failed, effect: summarizeEffects(events), ...(captureId && { capture_id: captureId }), failed, total_ms: Date.now() - t0, timing, events, state, image };
  }
}
