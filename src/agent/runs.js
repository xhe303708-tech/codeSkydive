// Agent run lifecycle for the HUD: one active run at a time (one UI), the thread the runs continue
// (thread.js) with its observational memory (observer.js), and delegation to an attached MCP agent
// (channel.js). Event delivery, planner/brain selection and the voice-take gate live in run-log.js,
// run-planner.js and run-intent.js; the turn executor is AgentRun (loop.js).
import { randomUUID } from "node:crypto";
import { AgentRun } from "./loop.js";
import { agentSettings, systemPrompt, AgentMemory } from "./settings.js";
import { Threads } from "./thread.js";
import { limitsFor } from "./projection.js";
import { contextTokens } from "../config.js";
import { Channel } from "./channel.js";
import { wantsDraw, drawNote, osWords } from "./tools.js";
import { taskNotes } from "./notes.js";
import { isLocal } from "../status.js";
import { agentName } from "../step.js";
import { Resident } from "./resident.js";
import { drawSettings } from "./reasoning.js";
import { deciderInfo, setDecider } from "./decider.js";
import { RunFailure } from "./run-failure.js";
import { switchRun } from "./switch.js";
import { Tasks } from "./tasks.js";
import { getBrokerForRuns } from "./permission-broker.js";
import { EarlyActions, openOnlyApp } from "./early.js";
import { fastOpenRun } from "./fast-open.js";
import { fastWebPlan, fastWebRun } from "./fast-web.js";
import { preflightFor } from "./preflight.js";
import { startAnnotationClearRun } from "./annotations.js";
import { wordsLang } from "./narrate.js";
import { VoiceOut } from "./voiceout.js";
import { RunLog } from "./run-log.js";
import { RunPlanner } from "./run-planner.js";
import { RunIntent } from "./run-intent.js";
import { RunMemory } from "./run-memory.js";
import { runWithConnection } from "../executor/connection-context.js";

const KEEP_RUNS = 50;
const MODES = ["continue", "new", "same"];

export class RunManager {
  // `brains` (tests): { planner(provider) -> brain, memory() -> brain, intent() -> brain, point() -> brain }
  // in place of real ones. `state` (service): the shared StateStore; without it memory opens its own.
  /**
   * @param {any} rt
   * @param {any} [brains]
   * @param {import("../state-store/index.js").StateStore | string | null} [state]
   */
  constructor(rt, brains = {}, state = null) {
    this.rt = rt;
    this.brains = brains;
    this.runs = new Map();
    this.active = null;
    this.memory = new AgentMemory(state ?? rt.cfg.logDir);
    this.threads = new Threads(this.memory);
    this.channel = new Channel(rt, this);
    this.resident = new Resident(rt, this); // same edit, new amount: no model turn (resident.js)
    this.tasks = new Tasks(this); // runs another app hands over (tasks.js)
    this.early = new EarlyActions(rt); // "open X" started while the user still speaks (early.js)
    this.eventLog = new RunLog({ keep: 2000 });
    this.voiceSubs = new Set(); // spoken feedback: a live planner's own voice (voiceout.js)
    this.voice = new VoiceOut({ cast: (ev) => this.cast(ev), runOf: (b) => this.runOfBrain(b) });
    this.planner = new RunPlanner({ rt, brains, hearVoice: (b, v) => this.voice.hear(b, v) });
    this.runIntent = new RunIntent({ rt, planner: this.planner, early: this.early, memory: this.memory, active: () => this.active });
    this.runMemory = new RunMemory({ rt, memory: this.memory, planner: this.planner });
    if (!brains.planner && rt?.cfg?.providers) this.plannerUsable(agentSettings(rt));
    if (rt && !rt.onStep) rt.onStep = (ev) => this.publish(ev);
  }

  get events() { return this.eventLog.events; }
  get seq() { return this.eventLog.seq; }
  get heldTake() { return this.runIntent.heldTake; }

  publish(e) {
    const ev = this.eventLog.publish({ ...e, ...(e.type === "final" && !e.lang ? wordsLang(this.runs.get(e.run_id)?.instruction) : null) });
    if (ev.type === "final" && ev.run_id) this.voice.end(ev.run_id);
    if (e.source === "mcp") this.rt.log?.(`mcp-step ${e.agent ?? "unknown"} ${e.action ?? "step"}`);
    else if (e.type !== "text") this.rt.log?.(`agent ${e.run_id} ${e.type}${e.state ? ` ${e.state}` : ""}${e.name ? ` ${e.name}` : ""}`);
    return ev;
  }

  // Events after seq `after` (all kept events when undefined), then live ones until unsubscribed.
  subscribe(fn, after) { return this.eventLog.subscribe(fn, after); }

  voicedLately(ms = 15_000) { return this.voice.lately(ms); } // what the apps may be saying now (voicecmd.js isEcho)
  listenVoice( /* voice events: GET /events listeners only, no seq, never logged */ fn, fresh = false) { if (fresh) this.voice.recent().forEach(fn); this.voiceSubs.add(fn); return () => this.voiceSubs.delete(fn); }
  cast(ev) { this.voice.remember(ev); for (const s of this.voiceSubs) s(ev); }
  runOfBrain(b) /* the unfinished run a realtime brain plans for: its own, else the run in progress */ { const r = [...this.runs.values()].find((x) => x.brain === b) ?? this.active; return r && !r.result ? r.id : null; }

  // Planner selection stays on RunPlanner; these delegates keep the RunManager API used by tasks,
  // the decider, the channel and tests.
  get reach() { return this.planner.reach; }
  set reach(reach) { this.planner.reach = reach; }
  provider(name, settings) { return this.planner.provider(name, settings); }
  plannerName(settings) { return this.planner.plannerName(settings); }
  plannerUsable(settings) { return this.planner.plannerUsable(settings); }
  brain(p, settings) { return this.planner.brain(p, settings); }
  pointBrain(settings) { return this.planner.pointBrain(settings); }
  memoryBrain(settings, planner) { return this.planner.memoryBrain(settings, planner); }

  // Start a run on a thread ("continue": the current one unless idle; "new"; "same": the current
  // one even if idle). A run in progress is stopped first, and the new run waits for it to settle
  // before it touches the thread log. The built-in agent gets its own helper connection owner.
  start(instruction, { provider, maxTurns, context, thread = "continue" } = {}) {
    return runWithConnection("agent:built-in", () => this.startRun(instruction, { provider, maxTurns, context, thread }));
  }

  startRun(instruction, { provider, maxTurns, context, thread = "continue" } = {}) {
    if (typeof instruction !== "string" || !instruction.trim()) throw new Error("instruction is required");
    if (!MODES.includes(thread)) throw new Error(`thread must be "continue" or "new"`);
    context = this.early.into(instruction, context);
    const clearAnn = provider ? null : startAnnotationClearRun(this, instruction, context);
    if (clearAnn) return clearAnn;
    const switched = provider ? null : switchRun(this, instruction);
    if (switched) return switched;
    // Pure "open <app>" and simple "open the browser and open <site/search>" takes need no model turn.
    // Anything with a further task ("…然后点击开始") falls through to the planner with the early-opened note.
    if (!provider && !(this.active && !this.active.result)) {
      const only = context?.early ? openOnlyApp(instruction, this.early.os, this.early.installed) : null;
      if (only && only.app === context.early) return fastOpenRun(this, instruction, only.app, only.said || only.app, context, thread);
      if (!context?.early) {
        // A typed (or late) click on a desktop shortcut: the planner cannot see the desktop, so click
        // the icon the same way the live-voice early path does and finish without a model turn.
        const lead = openOnlyApp(instruction, this.early.os, this.early.installed);
        if (lead?.desktop) {
          const action = this.early.begin(instruction, lead);
          return fastOpenRun(this, instruction, action.app, lead.said || action.app, context, thread, action);
        }
      }
      const web = fastWebPlan(instruction, { os: this.early.os, early: context?.early ?? null });
      if (web) return fastWebRun(this, instruction, web, context, thread);
    }
    const fast = this.resident.tryStart(instruction, { context, thread, provider });
    if (fast) return fast;
    const settings = agentSettings(this.rt);
    if (this.channel.delegates(settings, provider)) return this.delegate(instruction, { context, thread, settings });
    const p = this.provider(provider, settings);
    let brain = this.brain(p, settings); // before the run in progress stops: a bad provider throws here
    const failure = new RunFailure({ provider: p });
    const prev = this.active;
    if (prev && !prev.result) prev.stop();
    const t = this.threads.pick(thread);
    const limits = limitsFor(contextTokens(p));
    // A picture needs a planner that can design one: a local model only says so (provider canDraw
    // overrides). "continue" on a drawing task keeps it a drawing task.
    const canDraw = p.canDraw ?? !isLocal(p);
    // The user's words of this run: the instruction and the thread's last few requests ("continue" keeps the task's class).
    const said = [instruction, ...t.log.filter((m) => m.role === "user").slice(-4).map((m) => m.content)];
    const drawing = wantsDraw(said.map((content) => ({ role: "user", content })));
    // A picture is designed in one turn: the planner thinks harder for it (reasoning.js drawSettings).
    if (drawing && canDraw && drawSettings(p, settings) !== settings) brain = this.brain(p, drawSettings(p, settings));
    brain.failFast = true; // a used-up quota is told at once, never retried (failure.js)
    const run = new AgentRun({
      id: randomUUID(), instruction, brain, rt: this.rt, emit: (e) => this.publish(e), thread: t, limits, context, canDraw, drawing,
      agent: agentName(p.model || p.name), screen: this.rt.screen ?? null, judge: !!this.rt.judge,
      preflight: preflightFor(this.rt, !!this.brains.planner), failure,
      maxTurns: maxTurns ?? settings.maxTurns,
      system: systemPrompt(settings, p.realtime ? this.memory.load() : t.past, instruction) + (drawing ? drawNote(canDraw) : "") + taskNotes(said, { mod: osWords().mod }),
    });
    Object.assign(run, { provider: p.name });
    this.runs.set(run.id, run);
    this.evictOverflowRuns();
    this.active = run;
    run.closed = run.start(prev?.closed).then(() => this.recordRun(run, p)).then(() => this.afterRun(run, settings, p, limits));
    this.watchRunPermissions(run);
    return run;
  }

  // A run decided by the attached MCP agent, on a thread picked like start() does. The built-in
  // planner's provider sizes the thread's memory and observes it after the run (afterRun).
  delegate(instruction, { context, thread = "continue", settings = agentSettings(this.rt) } = {}) {
    const prev = this.active;
    if (prev && !prev.result) prev.stop();
    const t = this.threads.pick(thread);
    let p = this.rt.cfg.provider;
    try { p = this.provider(undefined, settings); } catch { /* keep the vision provider */ }
    const limits = limitsFor(contextTokens(p));
    const run = this.channel.run({ id: randomUUID(), instruction, context, thread: t, emit: (e) => this.publish(e) });
    this.runs.set(run.id, run);
    this.evictOverflowRuns();
    this.active = run;
    run.closed = run.start(prev?.closed).then(() => this.afterRun(run, settings, p, limits));
    this.watchRunPermissions(run);
    return run;
  }

  // Optional local record and end-of-run thread memory/observer scheduling (run-memory.js).
  recordRun(run, p) { return this.runMemory.record(run, p); }
  afterRun(run, settings, p, limits) { return this.runMemory.after(run, settings, p, limits); }

  // Per-run broker cleanup: session grants and open prompts never outlive their run.
  releaseRunPermissions(runId, reason = "run finished") {
    const broker = getBrokerForRuns(this);
    broker.cancelRun?.(runId, reason);
    broker.releaseRun?.(runId);
  }

  watchRunPermissions(run) {
    const broker = getBrokerForRuns(this);
    run.permissionBroker = broker;
    // The toolbox caches the broker in its constructor, so sync the manager broker here; the
    // channel delegate run has no toolbox (guarded below).
    if (run.toolbox) run.toolbox.broker = broker;
    const done = () => this.releaseRunPermissions(run.id);
    run.closed?.then?.(done, done);
  }

  evictOverflowRuns() {
    while (this.runs.size > KEEP_RUNS) {
      const oldId = this.runs.keys().next().value;
      this.runs.delete(oldId);
      this.releaseRunPermissions(oldId, "run evicted");
    }
  }

  // Is a voice take meant for the agent (run-intent.js)? Uses the memory provider, else the
  // planner's, with the task in progress and the agent's last reply as context.
  intent(text, options = {}) { return this.runIntent.check(text, options); }

  find(id) { return id ? this.runs.get(id) : this.active; }
  // Steer the run in progress. A finished run continues: the text starts a new run on its thread.
  steer(id, text, context) {
    if (typeof text !== "string" || !text.trim()) throw new Error("text is required");
    const run = this.find(id);
    if (!run) return null;
    if (run.result) {
      const same = run.threadId != null && run.threadId === this.threads.current?.id;
      return this.start(text, { provider: run.provider, context, thread: same ? "same" : "continue" });
    }
    run.steer(text, this.early.into(text, context));
    return run;
  }

  stop(id) {
    const run = this.find(id);
    if (run && !run.result) {
      run.stop();
      this.releaseRunPermissions(run.id, "run stopped");
    }
    return run;
  }

  resetMemory() { this.threads.reset(); }
  deciderInfo() { return deciderInfo(this); }

  setDecider(body = {}) {
    setDecider(this, body);
    return this.deciderInfo();
  }

  threadInfo() {
    const t = this.threads.current;
    if (!t) return { thread_id: null, observations: "", current_task: "", raw_messages: 0, observed_until: 0 };
    return {
      thread_id: t.id, observations: t.observations, current_task: t.currentTask, raw_messages: t.log.length,
      observed_until: t.observedUntil, pruned: t.pruned.size, observing: !!t.observing, idle: t.idle(),
    };
  }
}
