// Runtime: the long-lived object shared by the stdio entry and the HTTP service. It composes the
// executor, plan engine, action scheduler, tool state and MCP dispatcher. Requests on different apps
// run at the same time when the executor allows it (action-scheduler.js); tool dispatch and its
// per-tool state live in tool-dispatcher.js and tool-state.js.
import { setProviderSource } from "./relay/chain.js";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "./config.js";
import { createExecutor } from "./executor/native/backend.js";
import { Vision } from "./vision/index.js";
import { Engine } from "./engine.js";
import { describeScreen } from "./agent/screen.js";
import { ActionScheduler } from "./action-scheduler.js";
import { ToolDispatcher } from "./tool-dispatcher.js";
import { ToolState } from "./tool-state.js";
import { callDiscoveryTool, isDiscoveryTool } from "./discovery/index.js";
import { createCua } from "./cua/objects.js";
import { openLog } from "./logfile.js";
import { Points } from "./point/index.js";
import { pointConfig } from "./point/config.js";
import { VERSION } from "./version.js";
import { TOOLS } from "./mcp-tools.js";
export { VERSION, TOOLS };
export { laneOf, singleScreen } from "./tool-dispatcher.js";

export class Runtime {
  // deps (tests): {executor, vision, log} replace the configured ones. deps.desk: "front" (the app
  // service: foreground requests hold the host-wide desk), "all" (a stand-alone stdio Runtime: every
  // request runs alone and holds the desk) or unset (tests); deps.deskDir moves the desk.
  constructor(cfg = loadConfig(), deps = {}) {
    this.cfg = cfg;
    this._cuas = new WeakMap(); // executor -> (owner -> Cua)
    setProviderSource(() => this.cfg.providers); // provider fallbacks resolve by name (src/relay/chain.js)
    if (!deps.log) mkdirSync(cfg.logDir, { recursive: true });
    this.log = deps.log ?? openLog(join(cfg.logDir, "codeskydive.log"), { flushMs: cfg.logBufferMs });
    this.executor = deps.executor ?? createExecutor(cfg.executor, this.log);
    this.engine = new Engine(this.executor, deps.vision ?? new Vision(cfg.provider), { pollMs: cfg.pollMs });
    // The windows on screen, named to the built-in planner when a run starts (agent/screen.js); tests with a fake executor get none.
    this.screen = deps.executor ? deps.screen ?? null : () => describeScreen({ client: this.executor?.client });
    this.judge = !deps.executor; // the planner's answers get a verdict (agent/verify.js); scripted test brains have none to give
    this.scheduler = new ActionScheduler({ executor: this.executor, desk: deps.desk ?? null, deskDir: deps.deskDir, log: this.log });
    // Compatibility aliases for callers that report lanes or read the desk directory.
    this.lanes = this.scheduler.lanes;
    this.deskDir = deps.deskDir;
    this.toolState = new ToolState({ grantDeps: deps.grantDeps });
    /** @type {{ sync: (decider: string) => void, stop: () => void } | null} */
    this.deciderHost = null;
    const discovery = {
      handles: isDiscoveryTool,
      // Discovery still takes Runtime as its execution context until its operation modules have
      // explicit ports. Keeping that wiring here leaves ToolDispatcher independent of it.
      call: (name, args, client, hooks) => callDiscoveryTool(this, name, args, client, hooks),
    };
    this.dispatcher = new ToolDispatcher({
      cfg, log: this.log, engine: this.engine, scheduler: this.scheduler, state: this.toolState, discovery,
    });
  }

  get executor() { return this._executor; }
  // Tests swap the executor after construction; the scheduler must use the same instance.
  set executor(executor) { this._executor = executor; if (this.scheduler) this.scheduler.executor = executor; }

  get engine() { return this._engine; }
  // Tests also replace the engine; the dispatcher must execute the same one.
  set engine(engine) { this._engine = engine; if (this.dispatcher) this.dispatcher.engine = engine; }

  // Point shots (src/point/), made on first use; tests pass deps.points.
  get points() {
    this._points ??= new Points(this.cfg.point ?? pointConfig(), { vision: this.engine?.vision ?? null, log: this.log });
    return this._points;
  }
  set points(p) { this._points = p; }

  // The dispatcher and its ToolState own these fields now. Accessors keep the Runtime API used by
  // the agent tree, discovery and tests, and update the object that consumes each value.
  get latest() { return this.toolState.latest; }
  set latest(v) { this.toolState.latest = v; }
  get widths() { return this.toolState.widths; }
  set widths(v) { this.toolState.widths = v; }
  get onStep() { return this.toolState.onStep; }
  set onStep(v) { this.toolState.onStep = v; }
  get grantDeps() { return this.toolState.grantDeps; }
  set grantDeps(v) { this.toolState.grantDeps = v; }
  get lastShift() { return this.toolState.lastShift; }
  set lastShift(v) { this.toolState.lastShift = v; }
  get usage() { return this.dispatcher.usage; }
  set usage(v) { this.dispatcher.usage = v; }

  // Explicit scheduler facade; the lane/desk/index-owner logic lives in src/action-scheduler.js.
  run(fn, options = {}) {
    return this.scheduler.run(fn, options);
  }

  appKey(app) {
    return this.scheduler.appKey(app);
  }

  endTurn(apps) {
    return this.scheduler.endTurn(apps);
  }

  keepWidth(name, args) {
    this.toolState ??= new ToolState();
    return this.toolState.keepWidth(name, args);
  }

  // Explicit app/window objects bound to this runtime's executor. Each agent owner gets its own
  // Cua instance (monotonic opIds and helper connection context), cached per executor/owner pair.
  cua(owner = "default") {
    const executor = this.executor;
    if (!executor || (typeof executor !== "object" && typeof executor !== "function")) {
      throw new Error("runtime has no executor for CUA handles");
    }
    const text = owner == null ? "" : String(owner).trim();
    const key = text || "default";
    this._cuas ??= new WeakMap();
    let byOwner = this._cuas.get(executor);
    if (!byOwner) {
      byOwner = new Map();
      this._cuas.set(executor, byOwner);
    }
    if (!byOwner.has(key)) byOwner.set(key, createCua(executor, { owner: key }));
    return byOwner.get(key);
  }

  // hooks ({signal, onStep}) reach the plan engine: delegated runs (agent/delegate.js) use them
  // to interrupt an act and to show its steps on the HUD.
  // hooks.owner (default the client's name) is the agent session that owns element indices it read;
  // hooks.queued (the MCP request's signal) drops the call while it waits for its lane.
  async call(name, args = {}, client = "unknown", options = {}) {
    return this.dispatcher.call(name, args, client, options);
  }

  // A fresh MCP Server bound to this runtime (one per stdio process or HTTP request).
  // `clientHint` carries the HTTP client name recovered from mcp-session-id, header or User-Agent;
  // `owner` the MCP session, so two tabs of one client keep their own element indices apart.
  server(clientHint, owner, grant = null) {
    return this.dispatcher.server(clientHint, owner, grant);
  }
}
