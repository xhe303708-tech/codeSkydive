// One agent run: plan with a streaming brain, execute each tool call as soon as it is complete,
// feed results back, repeat until the model answers without a tool call. Interrupts:
//   steer(text)  aborts the model stream and the running step, then replans with the new message
//   stop()       aborts and ends the run
// A run works on a thread (thread.js): its messages join the thread's append-only log, and each
// request is a projection of that log (projection.js). Every action goes through Runtime.run,
// so runs and MCP clients share its per-app lanes (lanes.js): the tool calls of one turn on
// different apps run at the same time, those on one app in order, and the turn ends with one
// reset per app it touched.
import { pointedContext } from "../point/agent-tool.js";
import { SYSTEM_PROMPT, laneApp } from "./tools.js";
import { DEFAULT_CONTEXT_TOKENS } from "../config.js";
import { RealtimeBrain } from "./realtime.js";
import { videoFor } from "./video.js";
import { Thread, withContext } from "./thread.js";
import { limitsFor, shrinkOn413 } from "./projection.js";
import { Shots } from "./shots.js";
import { coords } from "./coords-link.js";
import { Verifier, highRiskStop, judgeOf, notDoneClaim, withBrowserNotice } from "./verify.js";
import { record } from "./record.js";
import { Budget, wrapUp } from "./budget.js";
import { answerTail, goOn } from "./cutoff.js";
import { retryStatus } from "./failure.js";
import { showOpened } from "./front.js";
import { RunToolbox } from "./run-tools.js";
import { pruneImageHistory } from "./narrative.js";
import { loadModelCalibration } from "../vision/calibrate.js";
import { runDccPolicy } from "../local/loop-dcc.js";
import { missingAppAnswer } from "./missing-app.js";

// Measured grounding profile (A/B calibration) for this planner, else its configured convention.
// A measured clean-frame pixel convention wins over the global default so clicks match what the
// model actually reads off the screenshot it received.
function plannerPreset(brain) {
  let profile = null;
  try {
    const model = brain?.model;
    if (model) profile = loadModelCalibration(model, { providerKey: brain?.name ? `${brain.name}/${model}` : undefined });
  } catch { profile = null; }
  const convention = profile?.convention ?? (brain?.convention ? coords().normalizeConvention(brain.convention) : undefined);
  return { convention, maxWidth: profile?.maxWidth ?? null };
}

// Run state FSM (SOTA §2.1.2): CONTINUE planning/acting, PENDING awaiting a permission decision
// (execution paused without consuming step budget), FINISH done, FAIL irrecoverable.
export const FSM = Object.freeze({ CONTINUE: "CONTINUE", PENDING: "PENDING", FINISH: "FINISH", FAIL: "FAIL" });

const STOPPED = "(Stopped by the user before finishing.)";

export class AgentRun {
  // canDraw: the planner may get the draw tool; drawing: the thread was already about a picture.
  constructor({ id, instruction, brain, rt, emit, maxTurns = 12, system = SYSTEM_PROMPT, thread, limits, context, canDraw = false, drawing = false, agent = "codeSkydive", only = null, gate = null, verify = true, screen = null, judge = false, preflight = null, failure = null }) {
    // failure: names why the planner failed for the final event (run-failure.js).
    Object.assign(this, { id, instruction, brain, rt, maxTurns, system, context, canDraw, drawing, agent, only, gate, screen, judge, preflight, failure });
    this.thread = thread ?? new Thread();
    this.threadId = this.thread.id;
    this.limits = limits ?? limitsFor(DEFAULT_CONTEXT_TOKENS);
    // A realtime session is stateful and indexes what it was sent: it gets the raw messages of
    // this run (append-only), with the thread's observations in its system prompt.
    this.stateful = brain instanceof RealtimeBrain || brain?.stateful === true;
    this.said = [instruction]; // the user's own words in this run (no context lines)
    this.inbox = [];
    this.stopped = false;
    this.ctl = null;
    this.seen = new Map(); // app -> last AX state shown to the model
    this.latest = new Map(); // app -> newest AX state read, for naming element targets
    this.stats = { turns: 0, tool_calls: 0, model_ms: 0, started: Date.now() };
    // Run-relative milestones for voice-loop diagnostics: when the HUD was told "planning", when
    // the first model token and first tool arrived, and when the first step reached the screen.
    this.milestones = {};
    this.emit = (e) => {
      const now = Date.now();
      if (e.type === "status" && this.milestones.status == null) this.milestones.status = now;
      if (e.type === "tool" && e.state === "started" && this.milestones.tool == null) this.milestones.tool = now;
      if ((e.type === "step" || e.type === "approach") && this.milestones.step == null) this.milestones.step = now;
      return emit({ ...e, run_id: id, t: now });
    };
    this.appsUsed = new Set(); // apps it acted on, for the usage log
    const preset = plannerPreset(brain);
    this.shots = new Shots({ ...(preset.convention && { convention: preset.convention }), ...(preset.maxWidth && { maxWidth: preset.maxWidth }) });
    this.dcc = runDccPolicy({ log: (m) => this.rt?.log?.(m) });
    // No answer before a look at what changed; a live planner also not before acting in the app it opened (verify.js).
    this.verifier = new Verifier({ enabled: verify, actFirst: this.stateful, said: () => this.said });
    this.toolbox = new RunToolbox(this);
  }

  // Start once `after` (the previous run on this thread) has settled: the log is touched by one
  // run at a time.
  start(after) {
    // Accept feedback is immediate: the HUD hears "planning" as soon as the run is created, before
    // waiting for a previous run to settle, the preflight health call or the screen description.
    this.status("planning");
    this.done = (async () => { if (after) await after.catch(() => {}); return this.loop(); })()
      .catch((e) => this.finish(false, `Error: ${e.message}`, "error", e.message))
      .then(async (r) => { await this.settled; return r; }); // the final event is out
    return this.done;
  }

  steer(text, context) {
    this.said.push(text); this.partial = ""; this.context = pointedContext(this.context, context); // a take may bring point shots (mark_screen)
    this.inbox.push(withContext(text, context));
    this.emit({ type: "status", state: "planning", message: "steered" });
    this.verifier?.discardPrefetch();
    this.ctl?.abort(new Error("steered"));
  }

  stop() { this.stopped = true; this.verifier?.discardPrefetch(); this.ctl?.abort(new Error("stopped")); this.toolbox?.broker?.cancelRun?.(this.id, "stopped by user"); this.toolbox?.broker?.releaseRun?.(this.id); }
  status(state, message) { this.emit({ type: "status", state, ...(message && { message }) }); }

  // Offsets from run creation (stats.started), in ms; null when a milestone never happened.
  timing() {
    const base = this.stats.started, rel = (t) => (t == null ? null : t - base);
    return { status_ms: rel(this.milestones.status), first_token_ms: rel(this.milestones.firstToken), first_tool_ms: rel(this.milestones.tool), first_step_ms: rel(this.milestones.step) };
  }

  finish(ok, text, state = ok ? "done" : "error", message) {
    if (this.result) return this.result;
    this.verifier?.discardPrefetch(false);
    this.toolbox?.endFocus?.();
    this.toolbox?.broker?.cancelRun?.(this.id, "run finished");
    this.toolbox?.broker?.releaseRun?.(this.id);
    if (this.video) { this.stats.video_frames = this.video.sent; this.video.stop().catch(() => {}); }
    this.brain.close?.(); // a realtime brain holds a session per run
    const t = this.thread; text = withBrowserNotice(text, this.said); // the one-time "browser control can be turned off" sentence
    if (this.runStart !== undefined) t.push({ role: "assistant", content: state === "stopped" ? STOPPED : answerTail(this, text) }, { kind: "answer", run: this.id });
    t.busy = false;
    t.lastActive = Date.now();
    const ms = Date.now() - this.stats.started;
    // Token use of the run's model calls (planner, wrap-up, judge): a chat brain's counts its requests, a realtime one its turns.
    const u = this.brain?.usage;
    const usage = u?.turns || u?.requests ? { ...u } : null;
    const timings = this.timing();
    if (timings.status_ms != null) {
      const v = (n) => (n == null ? "-" : `${n}ms`);
      this.rt?.log?.(`agent ${this.id} timing status=${v(timings.status_ms)} first_token=${v(timings.first_token_ms)} first_tool=${v(timings.first_tool_ms)} first_step=${v(timings.first_step_ms)} total=${ms}ms`);
    }
    this.result = { ok, text, state, ...(this.code && { code: this.code }), ...this.stats, ms, ...(usage && { usage }), timings };
    this.endMessage = message; // classified into an error code by the usage log, never sent
    const final = { type: "final", ok, text, ...(this.code && { code: this.code }), ...(this.browserOff && { browser_off: this.browserOff }), ...this.failure?.final(), turns: this.stats.turns, tool_calls: this.stats.tool_calls, ms, thread_id: t.id, timings, ...(this.video && { video_frames: this.video.sent, video_streamed: this.video.streamed }), ...(usage && { usage }) };
    this.settled = Promise.resolve().then(() => { this.emit(final); this.status(state, message); });
    return this.result;
  }

  // Drop what a finished run no longer needs; its messages live on in the thread.
  release() { this.seen.clear(); this.latest.clear(); this.inbox = []; this.thread = null; }

  // The request for this turn.
  view() {
    const t = this.thread;
    const system = this.system + this.toolbox.memoryBlock();
    if (this.stateful) return [{ role: "system", content: system + t.memoryBlock() }, ...t.log.slice(this.runStart)];
    t.prune(system, this.limits);
    return t.project(system);
  }

  // API-bound message copy: screenshots older than the last 3 turns are pruned to a text
  // placeholder. The original thread log is left intact for SFT.
  apiMessages() { return pruneImageHistory(this.view(), 3); }

  async loop() {
    const t = this.thread;
    t.busy = true;
    t.lastActive = Date.now();
    t.activate();
    this.runStart = t.log.length;
    // Preflight (helper readiness) and the screen description are independent: overlap them so a
    // slow helper health call or window enumeration does not add up. The planner model still waits
    // for preflight to pass (a missing helper never reaches the model).
    const screenP = this.screen ? Promise.resolve().then(() => this.screen()).catch(() => "") : Promise.resolve("");
    if (this.preflight) {
      const c = await this.preflight().catch((e) => ({ ok: false, code: "not_ready", message: e.message }));
      if (c?.ok === false) { this.code = c.code ?? "not_ready"; return this.finish(false, c.message || "codeSkydive is not ready yet.", "error", c.message); }
    }
    this.video = videoFor(this.brain, this.rt); // live frames of the app being worked on (video.js)
    const seen = await screenP;
    t.push({ role: "user", content: (seen ? `${seen}\n` : "") + withContext(this.instruction, this.context) }, { kind: "instruction", run: this.id });
    const budget = new Budget(this.maxTurns);
    for (let turn = 1; ; turn++) {
      if (this.stopped) return this.finish(false, "Stopped.", "stopped");
      if (this.inbox.length) budget.reset();
      while (this.inbox.length) t.push({ role: "user", content: this.inbox.shift() }, { kind: "steer", run: this.id });
      if (budget.stalled() || !budget.take()) {
        const end = await this.pause(budget);
        if (end) return end;
        continue; // steered while wrapping up: the steer starts a fresh budget
      }
      this.ctl = new AbortController();
      const signal = this.ctl.signal;
      // Device-Cloud gate: `local-only` refuses a cloud planner turn; loopback planners pass.
      this.dcc.refresh();
      const dccBlocked = this.dcc.gateFor(this.brain);
      if (dccBlocked) return this.finish(false, dccBlocked, "error", "dcc-blocked");
      if (turn > 1) this.status("planning", `turn ${turn}`);
      const execs = [];
      // Calls on one app run in order (a steer cancels the ones still waiting); calls on different
      // apps overlap. A call outside the app lanes (open_app) waits for all before it, and all after wait for it.
      let barrier = Promise.resolve();
      const onApp = new Map(), seqFor = new Map(); // app -> last call & latest sequence number this turn
      let r = null, err = null, thinking = false;
      try {
        await this.video?.flush();
        const turnAt = Date.now();
        r = await this.brain.turn({
          messages: this.apiMessages(), tools: this.tools(), signal,
          onThought: () => { if (!thinking) { thinking = true; this.status("thinking"); } },
          onText: (delta) => this.emit({ type: "text", delta }),
          onRetry: (r) => this.status(...retryStatus(r)),
          onToolCall: (call) => {
            this.verifier.discardPrefetch(); // a new tool turn invalidates a speculative verdict
            const app = laneApp(call)?.toLowerCase();
            const after = app ? Promise.all([barrier, onApp.get(app)]) : Promise.all(execs);
            const slot = execs.length, seq = app ? (seqFor.get(app) ?? 0) + 1 : 0; if (app) seqFor.set(app, seq);
            const skipState = app ? () => (seqFor.get(app) ?? 0) > seq : null;
            const p = after.then(() => this.exec(call, signal, slot, skipState));
            execs.push(p);
            if (app) onApp.set(app, p);
            else barrier = p;
          },
        });
        if (this.milestones.firstToken == null && r?.firstTokenMs != null) this.milestones.firstToken = turnAt + r.firstTokenMs;
      } catch (e) { err = e; }
      const results = await Promise.all(execs);
      // One reset per app the turn touched, each in its lane (a runtime without lanes resets once).
      if (results.length) await (this.rt.endTurn ? this.rt.endTurn(results.map((x) => x.app)) : this.rt.run(async () => {}));
      this.stats.turns++; this.stats.tool_calls += results.length;
      if (r) this.stats.model_ms += r.ms;
      this.emit({ type: "turn", n: turn, ms: r?.ms ?? null, first_token_ms: r?.firstTokenMs ?? null, sent_ms: r?.sentMs ?? null, bytes: r?.usage?.bytes ?? null, input: r?.usage?.input ?? null, tool_calls: results.map((x) => x.call.function.name), interrupted: signal.aborted });
      if (results.length) record(t, r?.text ?? "", results, this.seen, this.id);
      if (err && !signal.aborted) {
        if (shrinkOn413(err, t, this.rt.log)) continue;
        this.failure?.take(err, this);
        throw err;
      }
      const missing = results.find((x) => x.missingTarget);
      if (!signal.aborted && missing) return this.finish(false, missingAppAnswer(missing.missingTarget, this.said), "error", "missing app");
      if (signal.aborted || goOn(this, t, r, results)) continue; // an answer the output limit cut off goes on (#135)
      budget.settle(results);
      this.verifier.note(results);
      const risky = highRiskStop(results, this.said); if (risky) { this.browserOff = results.find((x) => x.failed?.highRisk?.browser)?.failed.highRisk.browser; return this.finish(false, risky, "error", "high-risk app"); } // never driven: say why; a browser left off names itself for its switch (#65)
      if (!results.length && !r.text && !this.nudged) {
        // An empty reply is neither an action nor an answer: ask once more.
        this.nudged = true;
        t.push({ role: "user", content: "You replied with nothing. Call the next tool, or answer if the task is done." }, { kind: "nudge", run: this.id });
        continue;
      }
      const back = !results.length && r.text ? await this.verifier.review(this.tools(), judgeOf(this, signal), r.text, this.video?.seenAt) : null;
      if (back?.push) { t.push({ role: "user", content: back.push }, { kind: "verify", run: this.id }); this.status("planning", "verifying"); continue; }
      if (back?.end) return this.finish(false, back.end, "error", "not verified");
      if (!results.length) { if (r.text) await showOpened(this); const own = notDoneClaim(r.text, [this.instruction]); return own ? this.finish(false, own, "error", "said not done") : this.finish(!!r.text, r.text || "The model gave no answer."); } // #59; a "NOT DONE:" answer ends unfinished
      // Remote planners: start the verdict check for the changes just made while the model plans
      // its next turn, so the answer (when it comes without another tool call) is not held up by
      // a second full model round trip. It is aborted and rolled back if the planner acts again.
      this.verifier.prefetch(judgeOf(this, null));
    }
  }

  // The budget ran out: one more request, without acting, for a progress report the user can
  // continue from. Returns the result, or null when a steer arrived meanwhile.
  async pause(budget) {
    this.verifier.discardPrefetch();
    const why = budget.reason();
    this.status("planning", "wrapping up");
    this.ctl = new AbortController();
    const signal = this.ctl.signal;
    let text = "";
    try {
      const r = await this.brain.turn({
        messages: [...this.apiMessages(), wrapUp(why)], tools: this.tools(), toolChoice: "none", signal,
        onText: (delta) => this.emit({ type: "text", delta }), onToolCall: () => {},
      });
      this.stats.turns++;
      this.stats.model_ms += r.ms ?? 0;
      text = (r.text ?? "").trim();
    } catch (e) {
      if (!signal.aborted) this.rt.log?.(`agent: wrap-up failed: ${e.message}`);
    }
    if (this.stopped) return this.finish(false, "Stopped.", "stopped");
    if (this.inbox.length) return null;
    return this.finish(false, text || `Paused: ${why}. Reply "continue" to resume.`, "error", `paused: ${why}`);
  }

  saidMessages() { return this.said.map((content) => ({ role: "user", content })); }

  tools() { return this.toolbox.tools(); }

  // Run one tool call; never throws (errors go back to the model as the tool result).
  exec(call, signal, slot = 0, skipState = null) { return this.toolbox.exec(call, signal, slot, skipState); }

  // Kept on AgentRun for its callers (look.js's answer check and tests); the work lives in RunToolbox.
  observe(args) { return this.toolbox.observe(args); }
  plan(plan, signal, slot = 0, skipState = null) { return this.toolbox.plan(plan, signal, slot, skipState); }
  onStep(step, slot = 0) { return this.toolbox.onStep(step, slot); }
}
