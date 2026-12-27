// Tool calls of one built-in run: the tool list, spoken-request guards, dispatch through Runtime's
// lanes, observe/plan result shaping and HUD step events. AgentRun keeps the turn loop and verifier.
import { resizeBar, wantsResize } from "./bar.js"; import { changeSettings, wantsAppSettings } from "./appsettings.js";
import { lookupProductDocs } from "./product-docs.js"; import { forwardPoints, markScreen } from "../point/agent-tool.js";
import { runPointTool } from "./side-tools.js"; import { planPreGlide } from "../action-speed.js";
import { runNativeTool } from "./native-tools/index.js";
import { notOpened, toPlan, browserPlan, openApp, openWeb, openSettings, toolsFor, wantsDraw, wantsFront, wantsQuit, wantsSettings, unrequestedApp } from "./tools.js";
import { resolveStep, windowTarget } from "../step.js";
import { stepNote } from "../action-result.js";
import { quotesPixels } from "./shots.js";
import { observeApp } from "../screentext.js";
import { laneOf } from "../tools.js";
import { canvasNote } from "../canvas.js";
import { getBrokerForRuns } from "./permission-broker.js"; import { runWithInputContext } from "../executor/input-context.js";
import { createFutilityGuard } from "./futility.js"; import { missingAppFailure } from "./missing-app.js";
import { formatMemoryBlock, wrapUntrusted, selectObservationProfile } from "./narrative.js";
import { sleep } from "../abort.js";
import { plannerScreenshotGate } from "../local/ground-local.js";
import { cursorAvailable, cursorId, waitCursor } from "./cursor-gate.js";

// The built-in agent is one owner of the element indices it reads (tools.js Runtime.run).
const KEEP = { reset: false }, OWNER = "codeskydive:agent";
// Tools the user must have asked for in words (activate_app is word-gated; broker is a second layer).
const GUARDS = {
  activate_app: [wantsFront, "the user did not ask to bring an app to the front"],
  open_settings: [wantsSettings, "the user did not ask for settings"],
  quit_app: [wantsQuit, "the user did not ask to close or quit an app"],
  resize_bar: [wantsResize, "the user did not ask to resize the command bar"],
  change_settings: [wantsAppSettings, "the user did not ask to change codeSkydive's settings"],
};

const CHROMIUM = /(msedge|chrome|chromium|brave|edge)/i;
let cdpPromise = null;
async function cdpDom() {
  if (cdpPromise === null) cdpPromise = import("../executor/cdp-dom.js").catch(() => null);
  return cdpPromise;
}

// Privacy guard for planner-bound screenshots: sensitive windows withhold images from non-loopback planners.
async function filterPlannerImage(run, app, image, token) {
  if (!image || !run?.brain) return { image, note: "" };
  const x = run.rt?.engine?.x;
  if (!x) return { image, note: "" };
  const gate = await plannerScreenshotGate({ x, app, brain: run.brain, token }).catch(() => ({ withhold: false }));
  return gate.withhold ? { image: null, note: gate.reason } : { image, note: "" };
}

export class RunToolbox {
  constructor(run) {
    this.run = run;
    this.broker = run.permissionBroker ?? getBrokerForRuns(null);
    this.futility = createFutilityGuard(); this.missingApp = missingAppFailure();
    this.focused = new Set(); // apps under a persistent focus session
    this.run.memory = this.run.memory ?? []; this.systemInputGranted = false; // run-local notes; cached system-input approval
  }

  tools() {
    const r = this.run;
    const all = toolsFor(r.saidMessages(), { canDraw: r.canDraw, drawing: r.drawing, canQuit: !!r.rt.engine?.x?.canQuit, shots: !!r.context?.point?.batch });
    return r.shots.tools(r.only ? all.filter((t) => r.only.has(t.function.name)) : all);
  }

  async currentToken(app) {
    const x = this.run.rt.engine?.x;
    if (typeof x?.lastToken !== "function") return undefined;
    const t = x.lastToken(app);
    return t?.then ? await t : t;
  }

  // Three-tier permission gate at the action execution boundary. Returns { allow, reason }.
  async gatePermission(name, args, signal) {
    const action = { kind: name, app: args.app, description: args.description, label: args.option,
      x: args.x, y: args.y, to: args.to, site: args.site, mark: args.mark, element: args.element };
    return this.broker.request(action, { runId: this.run.id, signal });
  }

  // System-input approval: one broker prompt per run, cached once granted; signal comes from exec.
  async authorizeSystemInput(req, signal) {
    if (this.systemInputGranted) return { allow: true };
    const res = await this.broker.request({
      kind: "system_input", app: req?.app,
      description: "Allow system mouse/keyboard and foreground control for this run?",
      label: req?.reason,
    }, { runId: this.run.id, signal });
    if (res?.allow) this.systemInputGranted = true;
    return res;
  }

  // Input context for one branch: system-input requests reach the broker; helper calls follow signal.
  withInput(fn, signal) {
    return runWithInputContext({ signal, authorize: (req) => this.authorizeSystemInput(req, signal) }, fn);
  }
  async focusApp(app, kind) {
    const x = this.run.rt.engine?.x;
    // Non-interference default: never pull targets to front (CODESKYDIVE_LEGACY_FOCUS=1 restores focusSession).
    if (!x || !app || typeof x.focusSession !== "function" || process.env.CODESKYDIVE_LEGACY_FOCUS !== "1") return;
    try {
      if (!this.focused.has(app)) { await x.focusSession(app, "begin", {}); this.focused.add(app); }
      else if (kind === "type" || kind === "key") await x.focusSession(app, "touch");
    } catch { /* focus session is best-effort; fakes omit it */ }
  }

  async endFocus() {
    const x = this.run.rt.engine?.x;
    if (x && typeof x.focusSession === "function") for (const app of this.focused) { try { await x.focusSession(app, "end", { restore: true }); } catch { /* cleanup never blocks */ } }
    this.focused.clear();
  }

  async exec(call, signal, slot = 0, skipState = null) {
    const r = this.run, name = call.function.name;
    if (signal.aborted) return { call, text: "cancelled: the user interrupted before this ran" };
    let args, binding = null;
    try {
      const raw = JSON.parse(call.function.arguments || "{}");
      const token = await this.currentToken(raw.app);
      args = r.shots.toFrame(name, raw, token);
      if (token) r.shots.setToken(raw.app, token);
      // The frame the model answered on binds its exact size + tokenId (uncropped source space),
      // so the plan's Rust click scales with the same size `toFrame` converted against.
      if (args?.size || args?.tokenId) binding = { size: args.size, tokenId: args.tokenId };
    } catch { return { call, text: "error: arguments are not valid JSON" }; }
    if (name === "memorize") return { call, ...this.memorize(args) };
    const guard = GUARDS[name];
    const appError = unrequestedApp(args?.app, r.saidMessages());
    const p = appError ? { error: appError } : guard && !guard[0](r.saidMessages()) ? { error: guard[1] } : await browserPlan(name, args, toPlan);
    const denied = p.error || !r.gate ? null : await r.gate(name, args, signal);
    if (signal.aborted) return { call, text: "cancelled: the user interrupted before this ran" };
    // Task runs with their own approval gate (`r.gate`) are already user-approved there; never double-prompt
    // in the broker, and never ask the broker about an action already refused by policy/task scope.
    const decision = (r.gate || p.error || denied) ? { allow: true } : await this.gatePermission(name, args, signal);
    if (signal.aborted) return { call, text: "cancelled: the user interrupted before this ran" };
    const fut = this.futility.observe({ kind: name, app: args.app, x: args.x, y: args.y, mark: args.mark, element: args.element, description: args.description, steps: args.steps });

    r.emit({ type: "tool", name, args, state: "started" });
    r.status("acting", name);
    const t0 = Date.now();
    let out;
    try {
      if (!decision.allow) out = { text: `error: ${decision.reason || "action not approved"}` };
      else if (!fut.allow) out = { text: `error: ${fut.reason}` };
      else if (p.error || denied) out = { text: `error: ${p.error || denied}` };
      else if (p.web) out = await this.withInput(() => this.openWeb(p, args, signal), signal);
      else if (p.open) out = await this.withInput(() => this.openAppCall(p, args), signal);
      else if (p.settings) { await r.rt.run(() => openSettings(), { ...KEEP, exclusive: true, label: "codeSkydive open_settings" }); out = { text: "ok: codeSkydive Settings is open in front of the user" }; }
      else if (p.bar) out = { text: await resizeBar(p.bar) };
      else if (p.appSettings) out = { text: await changeSettings(p.appSettings) };
      else if (p.productDocs) out = { text: lookupProductDocs(p.productDocs) };
      else if (p.forward || p.mark || p.annotate || p.clearAnnotations) out = await runPointTool(p, r);
      else if (p.native) {
        try {
          const na = p.native.args || {};
          const np = Array.isArray(na.point) ? na.point : (Number.isFinite(na.x) && Number.isFinite(na.y) ? [na.x, na.y] : (Array.isArray(na.from) ? na.from : null));
          const napp = na.app ?? args?.app ?? "screen";
          if (np) await this.onStep({ app: napp, action: p.native.name, point: np, size: null, label: p.native.name }, slot).catch(() => {});
        } catch { /* cosmetic cursor step never blocks execution */ }
        out = await this.withInput(() => runNativeTool(p.native.name, p.native.args, { rt: r.rt }), signal);
      }
      else if (p.clickMark != null) out = await this.withInput(() => this.clickMarkCall(p, args, signal), signal);
      else if (p.observe) { await this.focusApp(p.observe.app, "observe"); out = await r.rt.run(() => this.observe(p.observe), { ...KEEP, app: p.observe.app, owner: OWNER, label: `codeSkydive observe ${p.observe.app}` }); }
      else { await this.focusApp(p.plan.app, name); out = await r.rt.run(() => this.withInput(() => this.plan(p.plan, signal, slot, skipState, binding), signal), { ...KEEP, ...laneOf("act", p.plan), owner: OWNER, label: `codeSkydive ${name} ${p.plan.app}` }); }
    } catch (e) {
      out = { text: `error: ${e.message}` };
    }
    if (out.state) r.latest.set(out.app, out.state);
    const ok = !out.text.startsWith("error") && !out.text.startsWith("failed"); this.missingApp.note(name, args, out, ok);
    if (ok && out.app) r.video?.watch(out.app);
    const tool = p.observe ? "observe" : p.open ? "open_app" : p.plan ? "act" : null;
    if (tool) {
      const app = p.observe?.app ?? p.plan?.app ?? p.open;
      r.appsUsed.add(app);
      r.rt.usage?.action({ tool, app, steps: p.plan?.steps, ok, failed: out.failed, error: ok ? null : out.text, at: t0, ms: Date.now() - t0, client: "agent" });
    }
    r.emit({ type: "tool", name, state: ok ? "done" : "failed", ms: Date.now() - t0, note: out.text.slice(0, 300), ...(out.timing && { timing: out.timing }) });
    return { call, ...out };
  }

  async openWeb(p, args, signal) {
    const r = this.run;
    await this.focusApp(p.open, "open_app");
    const text = await r.rt.run(() => openWeb(p.open, p.web, { x: r.rt.engine?.x }), { ...KEEP, exclusive: true, label: `codeSkydive open_app ${p.open} ${p.web.url} (foreground)` });
    await this.openedCursor(p.open);
    return { app: p.open, text };
  }

  // open_app: resolve generic aliases, open with front focus, verify by pid/window (slow UWP retry),
  // and surface elevated targets as structured feedback instead of a blind retry loop.
  async openAppCall(p, args) {
    const r = this.run, x = r.rt.engine?.x;
    let resolved = p.open;
    if (typeof x?.resolveApp === "function") { try { const res = await x.resolveApp(p.open); resolved = res?.app ?? resolved; } catch { /* keep literal */ } }
    await this.focusApp(resolved, "open_app");
    let opened;
    try {
      opened = await r.rt.run(() => openApp(resolved, { front: true, file: p.file }), { ...KEEP, app: resolved, label: `codeSkydive open_app ${resolved}` });
    } catch (e) {
      if (/permission: elevated|ELEVATED_TARGET/i.test(e.message ?? "")) {
        return { app: resolved, elevated_required: true, text: `error: ${resolved} requires Administrator control. Enable the Admin control toggle in Settings and authorize the UAC prompt; do not retry.` };
      }
      throw e;
    }
    // Post-open verify: retry window enumeration for slow UWP/slow apps (Calculator, Edge).
    let appName = typeof opened === "string" ? opened : resolved;
    for (let i = 0; i < 3 && typeof x?.ax === "function"; i++) { const read = await x.ax?.(appName).catch((e) => ({ missing: notOpened(appName, e) })); if (!read?.missing) break; await new Promise((res) => setTimeout(res, 1000)); }
    const as = typeof opened === "string" && opened !== p.open ? `${opened} (no installed app has the id ${p.open}; call it "${opened}" from now on)` : resolved;
    const snapshot = await this.observe({ app: appName, screenshot: true }).catch(() => null);
    await this.openedCursor(appName);
    return { app: appName, ...(snapshot?.state && { state: snapshot.state }),
      text: `ok: opened ${as}${p.file ? ` (${p.file})` : ""}` + (snapshot?.image ? "; screenshot follows in the next result" : "") };
  }

  // Opening an app is an agent step with no click target of its own; show the virtual pointer on the new window.
  async openedCursor(appName) {
    try {
      const r = this.run, x = r.rt.engine?.x;
      const frame = x?.lastWindow?.(appName) ?? x?.windows?.get?.(appName) ?? null;
      if (!frame) return;
      const point = [frame.x + frame.width / 2, frame.y + frame.height / 2];
      r.emit({ type: "step", app: appName, action: "open", point, x: point[0], y: point[1], label: appName,
        ...windowTarget(frame), agent: r.agent, agent_id: `planner:${r.agent}` });
    } catch { /* the cursor is cosmetic and must never block the task */ }
  }

  // memorize: run-local working memory. Never calls the native executor or the model API.
  memorize(args) {
    const fact = String(args.fact ?? "").trim();
    if (!fact) return { text: "error: fact is required" };
    const notes = this.run.memory;
    notes.push(fact.slice(0, 240)); if (notes.length > 40) notes.shift();
    return { text: `ok: saved to working memory (${notes.length} note${notes.length === 1 ? "" : "s"})` };
  }

  memoryBlock() { return formatMemoryBlock(this.run.memory); } // planner `<working_memory>` block

  // SoM mark click: bound to the current frame token/captureId and sent through NativeExecutor's mark path.
  async clickMarkCall(p, args, signal) {
    const r = this.run, x = r.rt.engine?.x, app = args.app;
    const token = await this.currentToken(app);
    if (p.captureId && token && String(token.id ?? token.captureId) !== String(p.captureId) && String(token.captureId ?? token.id) !== String(p.captureId)) {
      return { app, text: `error: stale captureId for mark #${p.clickMark}: mark belongs to an older screenshot; observe again to refresh marks` };
    }
    if (typeof x?.click !== "function") return { app, text: "error: executor does not support mark clicks" };
    // Emit a HUD step before clicking so the virtual agent cursor points at the mark and pulses there.
    let screen = null;
    let gate = null;
    try {
      const marks = token?.marks ?? [];
      const m = marks.find((mk, i) => String(mk.id ?? i) === String(p.clickMark) || String(mk.label) === String(p.clickMark));
      const c = m?.center || (Array.isArray(m?.bbox) && m.bbox.length >= 4 ? [m.bbox[0] + m.bbox[2] / 2, m.bbox[1] + m.bbox[3] / 2] : null);
      const frame = x.lastWindow?.(app) ?? x.windows?.get?.(app) ?? null;
      if (c && token && frame) {
        const cw = token.contentWidth || token.sourceWidth || 1, ch = token.contentHeight || token.sourceHeight || 1;
        const crw = token.cropSourceWidth ?? token.sourceWidth ?? cw, crh = token.cropSourceHeight ?? token.sourceHeight ?? ch;
        const ox = token.cropOrigin?.[0] ?? 0, oy = token.cropOrigin?.[1] ?? 0;
        const src = [ox + c[0] * (crw / cw), oy + c[1] * (crh / ch)];
        const size = { width: token.sourceWidth || token.width || frame.width, height: token.sourceHeight || token.height || frame.height };
        screen = [Math.round((frame.x + src[0] / (size.width / frame.width)) * 10) / 10, Math.round((frame.y + src[1] / (size.height / frame.height)) * 10) / 10];
      }
      // Visual approach only: the cursor starts gliding toward the mark while the click below is
      // dispatched immediately; the click no longer waits out the animation (170-440 ms saved).
      const { ms } = planPreGlide(r.rt.engine, app, c ?? null); if (ms > 0) r.emit({ type: "approach", app, action: "approach", approach: true, ...(screen && { point: screen, x: screen[0], y: screen[1] }), ...(screen && windowTarget(frame)), agent: r.agent, agent_id: `planner:${r.agent}` });
      if (signal?.aborted) return { app, text: "aborted" };
      gate = cursorAvailable() ? cursorId() : null;
      r.emit({ type: "step", app, action: "click", ...(screen && { point: screen, x: screen[0], y: screen[1] }), ...(screen && windowTarget(frame)), label: `mark #${p.clickMark}`, agent: r.agent, agent_id: `planner:${r.agent}`, ...(gate && { cursor_id: gate }) });
    } catch { /* HUD step is cosmetic */ }
    if (gate) await waitCursor(gate);
    const route = process.env.CODESKYDIVE_CLICK_ROUTE || "background";
    const res = await x.click(app, { mark: p.clickMark }, {
      ...(p.button && { button: p.button }), ...(p.count && { count: p.count }), route,
      ...(token?.id != null && { captureId: String(token.id) }), ...(p.captureId && { captureId: p.captureId }),
      ...(signal && { signal }),
    });
    return { app, text: `ok: ${typeof res === "string" ? res : JSON.stringify(res)}` };
  }

  async observe({ app, screenshot }) {
    const r = this.run, x = r.rt.engine.x;
    const drawMode = r.canDraw && (r.drawing || wantsDraw(r.saidMessages()));
    // Board profile: a short luma settle before the frame; other profiles are unchanged.
    if (selectObservationProfile(r.instruction ?? "", r.context ?? {}) === "board") {
      await sleep(50).catch(() => {});
    }
    const { text, png, timing } = await observeApp(x, { app, screenshot, ...(screenshot && !drawMode && { max_width: r.shots.maxWidth, format: "jpeg" }) }), f0 = Date.now();
    // Bind the token of the frame just shown so the next model click converts against THIS image.
    const token = x?.lastToken?.(app);
    if (token) r.shots.setToken(app, token);
    const image = await r.shots.fit(app, png, { keepSize: quotesPixels(text) }); timing.fit_ms = Date.now() - f0;
    const filtered = await filterPlannerImage(r, app, image, token);
    const canvas = !filtered.image && png ? "" : (png && drawMode ? canvasNote(png, r.shots.scaleOf(app)) : "");
    const observed = wrapUntrusted(text), base = canvas ? `${observed}\n\n${canvas}` : observed;
    const state = filtered.note ? `${base}\n\n[Privacy guard: screenshot withheld from the planner (${filtered.note}); work from local UI text or local tools.]` : base;
    return { app, text: filtered.note ? `ok: local UI text of ${app} (screenshot withheld by privacy guard)` : `ok: state of ${app} follows`, state, image: filtered.image, timing };
  }

  async plan(plan, signal, slot = 0, skipState = null, binding = null) {
    const r = this.run, x = r.rt.engine?.x;
    const bound = binding?.tokenId != null && typeof x?.tokenById === "function" ? x.tokenById(binding.tokenId) : null;
    const token = bound ?? await this.currentToken(plan.app);
    const cropSize = token && { width: token.sourceWidth ?? token.width, height: token.sourceHeight ?? token.height };
    const hooks = {
      signal, onStep: (s) => this.onStep(s, slot), onApproach: (s) => this.onStep(s, slot),
      ...(token && { token, tokenId: binding?.tokenId ?? token.id, size: binding?.size ?? cropSize }),
      ...(skipState && { skipState }),
    };
    const res = await r.rt.engine.plan(plan, hooks);
    const notes = res.events.map(stepNote).join("; "), text = res.ok ? `ok: ${notes} (${res.total_ms} ms)` : `failed: ${res.failed.error}`;
    const f0 = Date.now(), fitted = await r.shots.fit(plan.app, res.image); // timing: where the act spent its time (bench/speed)
    const filtered = await filterPlannerImage(r, plan.app, fitted, token);
    const state = filtered.note ? `${res.state ?? ""}\n[Privacy guard: screenshot withheld (${filtered.note})]`.trim() : res.state;
    const out = { app: plan.app, text, state, image: filtered.image, failed: res.failed, timing: { ...res.timing, fit_ms: Date.now() - f0, steps: res.events.map((e) => [/(\w+)/.exec(e.step)?.[1] ?? "?", e.ms]) } };
    return out;
  }

  // HUD step event: target in global screen points, the planner's agent name; calls of one turn may overlap, so each gets its own cursor.
  async onStep(step, slot = 0) {
    const r = this.run;
    const ev = await resolveStep(r.rt.engine.x, r.latest.get(step.app), step);
    const gate = cursorAvailable() && ["click", "drag", "scroll"].includes(step.action) ? cursorId() : null;
    r.emit({ ...ev, ...(gate && { cursor_id: gate }), ...(step.approach ? { type: "approach", approach: true } : {}), agent: slot ? `${r.agent} ${slot + 1}` : r.agent, agent_id: `planner:${r.agent}${slot ? `#${slot + 1}` : ""}` });
    if (gate) await waitCursor(gate);
  }
}
