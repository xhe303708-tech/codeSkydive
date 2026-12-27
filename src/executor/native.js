// codeSkydive's native executor: talks to the macOS (native/) or Windows (native-win/) helper over
// JSON lines (docs/native-executor.md, docs/windows-executor.md). Same methods as codeSkydiveExecutor.
// Both helpers serve overlapping requests per app (`concurrent`), keyed by process (`laneKey`).
import { NativeClient, ConnectionLost } from "./native/client.js";
import { DEFAULT_SOCKET, findHelper, helperCandidates, launchHelper } from "./native/helper.js";
import { drawFront } from "./pen.js";
import { canvasClick, keyAfterFrontClick } from "./canvas-click.js";
import { drawFrontWin, raiseWin } from "./pen-win.js";
import { CdpBridge } from "./cdp.js";
import { AppNames } from "./native/apps.js";
import { scaleDown } from "./native/scale.js";
import { Quits } from "./native/quits.js";
import { replaceStale } from "./native/fresh.js";
import { platform } from "../platform/index.js";
import { actionResult, fromHelperReply } from "../action-result.js";
import { TokenCache } from "./native/token-cache.js";
import { AdminChannel, isElevatedError, elevatedError } from "./native/admin-channel.js";
import { frameOps } from "./native/frame-ops.js";
import { elementOps } from "./native/element-ops.js";
import { lifecycleOps } from "./native/lifecycle-ops.js";
import { clickCall, dragCall, scrollCall } from "./native/click-ops.js";
import { bindingArgs, callSignal, ensureSystemInput, isAbortFailure, legacyPhysical, physicalAllowed, resolveInputMode, systemInputRequired } from "./input-guard.js";
import { currentConnectionOwner } from "./connection-context.js";

const READS = new Set(["ax", "frame", "hash", "window", "element"]);
const ACTIONS = new Set(["click", "type", "key", "drag", "scroll"]);
const NO_LAUNCH = new Set(["pid", "reset", "quit"]);

export class NativeExecutor {
  constructor({ socket = DEFAULT_SOCKET, nativeApp, timeoutMs = 30000, launchWaitMs = 15000 } = {}, log = () => {}, deps = {}) {
    this.log = log;
    this.timeoutMs = timeoutMs;
    this.canDraw = deps.draw ?? platform.draw;
    this.pen = deps.pen ?? (platform.name === "win32" ? drawFrontWin : drawFront);
    this.canvasClick = deps.canvasClick !== undefined ? deps.canvasClick : (platform.name === "darwin" ? canvasClick : null);
    this.raiseWin = deps.raiseWin ?? null; // legacy injection (pen-win raise)
    this.sizes = new Map(); this.blanks = new Map(); // app -> size of the last frame; whether blank
    this.scales = new Map(); // app -> frame scale (DPI / 96), for CDP CSS pixel mapping
    this.windows = new Map(); // app -> window of the last frame captured ({x, y, width, height, id})
    this.cdp = deps.cdp !== undefined ? deps.cdp : (platform.name === "win32" ? new CdpBridge(log) : null);
    this.names = deps.names ?? new AppNames();
    this.dumps = new Map(); this.captureIds = new Map(); // app -> last AX dump; last capture_id
    this.supportsTokens = true;
    this.scaleDown = deps.scaleDown ?? scaleDown;
    this.concurrent = deps.concurrent ?? true;
    this.pids = new Map(); // app name -> {key, at}
    this.canQuit = deps.canQuit ?? true; this.quitEscape = deps.quitEscape ?? platform.name !== "win32";
    this.quits = deps.quits ?? new Quits();
    this.found = new Map(); this.lastActions = new Map(); // app -> Start menu id; last ActionResult
    this.findApp = deps.findApp ?? platform.findApp ?? null;
    // Lane 3: alias cache (lowercased input -> canonical app), frame tokens, admin channel.
    this.appAliases = new Map();
    this.tokens = new TokenCache();
    this.admin = deps.admin ?? new AdminChannel({ log, createClient: deps.adminClientFactory });
    this.supportsResolve = null; // null: unknown, true/false after probing the helper
    this.client = deps.client ?? (deps.clientFactory ? deps.clientFactory() : new NativeClient({
      path: socket,
      log,
      launchWaitMs,
      verify: deps.verify !== undefined ? deps.verify : (platform.name === "darwin" ? (c) => replaceStale(c, log) : null),
      launch: async () => {
        const app = (deps.findHelper ?? findHelper)(nativeApp);
        if (!app) throw new Error(`${platform.helperName} not found (looked in ${helperCandidates(nativeApp).join(", ")})`);
        this.log(`native: launching ${app}`);
        await (deps.launchHelper ?? ((p) => launchHelper(p, undefined, { socket })))(app);
      },
    }));
  }
  canonicalKey(app) { return String(app ?? "").trim().toLowerCase(); }
  // One op. Reads are retried once when the connection drops mid-call (the helper restarted);
  // actions are not, since the helper may already have performed them.
  // `timeoutOrOpts` accepts either a timeout number or call options { timeoutMs, signal, owner };
  // the signal is forwarded to NativeClient.call so in-flight helper requests can be cancelled.
  async op(op, args = {}, timeoutOrOpts = this.timeoutMs, extra = {}) {
    const callOpts = typeof timeoutOrOpts === "object" && timeoutOrOpts !== null ? timeoutOrOpts : extra;
    const timeoutMs = typeof timeoutOrOpts === "number" ? timeoutOrOpts : (callOpts.timeoutMs ?? this.timeoutMs);
    const signal = callSignal(callOpts);
    const owner = callOpts.owner ?? currentConnectionOwner();
    const options = { timeoutMs, ...(signal && { signal }), ...(owner && owner !== "default" && { owner }) };
    if (["click", "type", "key", "scroll", "draw", "fill_password"].includes(op)) this.lastInputAt = Date.now();
    if (args.app && !NO_LAUNCH.has(op)) await this.notQuit(args.app);
    const name = args.app;
    if (name) {
      const cached = this.appAliases.get(this.canonicalKey(name));
      args = { ...args, app: cached?.app ?? this.found.get(name) ?? (await this.names.resolve(name)) };
    }
    const client = (await this.admin.activeClient().catch(() => null)) ?? this.client;
    try {
      const r = await client.call(op, args, options);
      if (name && ACTIONS.has(op)) this.lastActions.set(name, fromHelperReply(op, r));
      return r;
    } catch (e) {
      if (isElevatedError(e) && this.admin.refresh().enabled !== true) throw elevatedError(name, `native ${op}: ${e.message}`);
      if (this.findApp && name && !NO_LAUNCH.has(op) && /no running app or program named/.test(e.message)) return this.startMenu(op, args, name, timeoutMs, e);
      if (!(e instanceof ConnectionLost) || !READS.has(op)) throw e;
      this.log(`native: ${op} lost its connection; retrying once`);
      return this.client.call(op, args, options);
    }
  }
  // Resolves a generic/friendly app name to the helper's canonical id through the native `resolve`
  // op, caching the mapping. The probe runs only on explicit open/raise (or when the helper has
  // already reported support); ordinary reads/clicks fall back to the original string so fakes and
  // unit tests keep working. Never throws.
  async resolveApp(app, { probe = true } = {}) {
    const requested = app == null ? "" : String(app);
    if (!requested) return { app: requested, pid: null, window: null, running: false, name: null, requestedApp: "" };
    const key = this.canonicalKey(requested);
    const hit = this.appAliases.get(key);
    if (hit) return { ...hit, requestedApp: requested };
    let reply = null;
    const signal = callSignal({});
    if (probe && this.supportsResolve !== false) {
      try {
        reply = await this.client.call("resolve", { app: requested }, { timeoutMs: 3000, launch: false, ...(signal && { signal }) });
        this.supportsResolve = true;
      } catch (e) {
        if (isAbortFailure(e, signal)) throw e;
        if (/unknown op|not-found|unsupported/.test(e?.native ?? e?.message ?? "")) this.supportsResolve = false;
        reply = null;
      }
    }
    const hasCanonical = reply && (reply.app || reply.running === true || reply.pid || reply.window);
    const canonical = hasCanonical ? reply.app : requested;
    const info = {
      app: canonical ?? requested,
      name: reply?.name ?? null,
      pid: reply?.pid ?? null,
      window: reply?.window ?? null,
      running: reply?.running ?? false,
      requestedApp: requested,
    };
    if (reply?.app && reply.app !== requested) this.appAliases.set(key, { app: info.app, name: info.name, pid: info.pid, window: info.window, running: info.running });
    return info;
  }
  async ax(app, full = true) {
    const r = await this.op("ax", { app, full });
    this.dumps.set(app, r.text);
    if (r.capture_id) this.captureIds.set(app, r.capture_id);
    return r.text;
  }
  lastCaptureId(app) { return this.captureIds.get(app) ?? null; }
  // Size of the last frame captured for app (the space of coordinates a model saw), or null.
  lastSize(app) { return this.sizes.get(app) ?? null; }
  lastBlank(app) { return this.blanks.get(app) ?? false; }
  async hash(app) { return String((await this.op("hash", { app })).hash); }
  // Pixels refer to the last captured window so coordinate input never lands on a different window.
  measured(app, point) {
    const tok = typeof this.lastToken === "function" ? this.lastToken(app) : null;
    const w = Array.isArray(point) ? (this.windows.get(app) ?? tok?.window ?? null) : null;
    // Width/height are the rendered image pixels the model saw (the coordinate space callers
    // without an explicit size read off the screenshot); sourceWidth/Height are the unscaled DIPs.
    const size = tok?.width && tok?.height ? { width: tok.width, height: tok.height } : this.lastSize(app);
    const id = w?.id ?? tok?.hwnd;
    return id && size ? { window: id, size } : {};
  }
  takeLastAction(app) { const r = this.lastActions.get(app) ?? null; this.lastActions.delete(app); return r; }
  async viaCdp(op, args) {
    const ok = this.cdp ? await this.cdp.tryOp(op, args, { scale: this.scales.get(args.app) }) : null;
    if (ok && args.app) this.lastActions.set(args.app, actionResult({ effect: "unverifiable", route: "cdp" }));
    return ok;
  }
  async click(app, target, opts = {}) { return clickCall(this, app, target, opts); }
  // Prefer background input (PostMessage/MSAA/CDP) so the user's pointer never moves. In auto mode a
  // `needs-focus` reply is retried as system input only after the idle guard and authorization;
  // background mode never falls back (system-input-required), system mode never enters here.
  async opBackground(op, args, timeoutMs = this.timeoutMs, opts = {}) {
    const mode = opts.modeResolved ?? resolveInputMode(opts);
    const sig = callSignal(opts);
    const callOpts = { ...opts, signal: sig };
    if (mode === "system") return this.op(op, args, timeoutMs, callOpts);
    if (opts.modeResolved == null && legacyPhysical(opts)) return this.op(op, args, timeoutMs, callOpts);
    try { return await this.op(op, { ...args, route: "background" }, timeoutMs, callOpts); }
    catch (e) {
      if (isAbortFailure(e, sig)) throw e;
      const msg = e?.message ?? String(e);
      if (/user-busy/i.test(msg)) throw new Error(`${op} deferred without stealing input: user keyboard/mouse is active or a game is in front`);
      if (!/needs-focus/i.test(msg)) throw e;
      if (mode === "background") throw systemInputRequired(op, args.app, msg);
      const g = await physicalAllowed(this.client, { signal: sig });
      if (!g.ok) throw new Error(`${op} deferred without stealing mouse/focus: ${g.reason}`);
      await ensureSystemInput({ app: args.app, op, mode: "auto", reason: `${op} background route needs focus`, signal: sig });
      return this.op(op, args, timeoutMs, callOpts);
    }
  }
  // Posted WM_CHAR keys are silently dropped by Chromium/Electron/WinUI fields even when they reply ok.
  // When the user is idle (physical-only hook idle check) use real physical typing/keys first after
  // authorization; denied auto authorization falls back to background delivery, explicit system fails.
  async inputWithPhysicalFirst(op, args, timeoutMs = this.timeoutMs, opts = {}) {
    const mode = opts.modeResolved ?? resolveInputMode(opts);
    const sig = callSignal(opts);
    const callOpts = { ...opts, signal: sig };
    if (mode === "background") return this.opBackground(op, args, timeoutMs, { ...callOpts, modeResolved: "background" });
    if (mode === "system") {
      await ensureSystemInput({ app: args.app, op, mode, reason: `${op} explicitly requests system input`, signal: sig });
      return this.op(op, { ...args, route: "physical" }, timeoutMs, callOpts);
    }
    if (opts.modeResolved == null && legacyPhysical(opts)) return this.op(op, args, timeoutMs, callOpts);
    const g = await physicalAllowed(this.client, { signal: sig });
    if (g.ok) {
      let allowed = false;
      try { await ensureSystemInput({ app: args.app, op, mode: "auto", reason: `${op} will use physical foreground delivery`, signal: sig }); allowed = true; }
      catch (e) { if (isAbortFailure(e, sig)) throw e; }
      if (allowed) {
        try { return await this.op(op, args, timeoutMs, callOpts); }
        catch (e) { if (isAbortFailure(e, sig)) throw e; }
      }
    }
    return this.opBackground(op, args, timeoutMs, { ...callOpts, modeResolved: "background" });
  }
  async type(app, text, opts = {}) {
    const mode = resolveInputMode(opts);
    if (mode !== "system" && await this.viaCdp("type", { app, text })) return "ok";
    await this.inputWithPhysicalFirst("type", { app, text, ...bindingArgs(opts) }, Math.max(this.timeoutMs, 50 * text.length), opts);
    return "ok";
  }
  async typeTarget(app) { return this.op("typetarget", { app }, 5000); } // where text would go, read without typing (src/chatguard.js)
  async key(app, key, repeat, opts = {}) {
    if (repeat && typeof repeat === "object") { opts = repeat; repeat = 1; }
    const mode = resolveInputMode(opts);
    if (mode !== "system" && await this.viaCdp("key", { app, key })) return "ok";
    const r = await this.inputWithPhysicalFirst("key", { app, key, ...(repeat > 1 && { repeat }), ...bindingArgs(opts) }, this.timeoutMs, opts);
    return repeat > 1 ? (r?.pressed ?? 1) : (this.canvasClick && (await keyAfterFrontClick(this, app, key, r))) || "ok";
  }
  async drag(app, from, to, opts = {}) { return dragCall(this, app, from, to, opts); }
  // Polylines: each segment is a physical SendInput drag (auto -> physical on Windows). Returns segment count.
  async strokes(app, lines, opts = {}) {
    let n = 0;
    for (const l of lines) for (let i = 1; i < l.length; i++) { await this.drag(app, l[i - 1], l[i], opts); n++; }
    return String(n);
  }
  async scroll(app, target, direction = "down", pages = 1, opts = {}) { return scrollCall(this, app, target, direction, pages, opts); }
  // Open an app (or a URL/file) through the helper's `open` op; caches the alias to its canonical id.
  async openApp(app, opts = {}) {
    const r = await this.op("open", {
      app,
      front: !!opts.front,
      ...(opts.url && { url: opts.url }),
      ...(opts.file && { file: opts.file }),
      ...(opts.path && { path: opts.path }),
    });
    const canonical = r?.app ?? app;
    const running = r?.running ?? Boolean(r?.pid ?? r?.window);
    if (r?.app) this.appAliases.set(this.canonicalKey(app), { app: canonical, name: r.name ?? null, pid: r.pid ?? null, window: r.window ?? null, running });
    return { app: canonical, name: r?.name ?? null, pid: r?.pid ?? null, window: r?.window ?? null, running, front: !!opts.front };
  }
  // Bring the app's window to the front via the helper's `raise` op; caches the alias.
  async raise(app) {
    if (this.raiseWin) { // legacy injection path (pen-win), kept for existing callers/tests
      return this.raiseWin((await this.op("window", { app }, 15000)).windowId);
    }
    const r = await this.op("raise", { app });
    const canonical = r?.app ?? app;
    this.appAliases.set(this.canonicalKey(app), { app: canonical, name: r?.name ?? null, pid: r?.pid ?? null, window: r?.window ?? null, running: true });
    return { app: canonical, pid: r?.pid ?? null, window: r?.window ?? null };
  }
  // Persistent foreground focus session: begin / touch / end. On `end` restore defaults true.
  async focusSession(app, action = "begin", opts = {}) {
    const restore = action === "end" ? (opts.restore !== false) : opts.restore;
    return this.op("focus_session", { app, action, ...(opts.window != null && { window: opts.window }), ...(restore != null && { restore }) });
  }
  // UIA element under a screen point (physical px): {window, name, control_type, bbox} or null.
  async hitTest(app, opts = {}) {
    return this.op("hit_test", { app, ...(opts.x != null && { x: opts.x }), ...(opts.y != null && { y: opts.y }) });
  }
  // Persistent elevated helper client when admin control is enabled, else null.
  async activeAdminClient() { return this.admin.activeClient(); }
  // Throttled health check of the elevated pipe; updates shared admin-control.json fields.
  async checkAdminHealth() { return this.admin.healthCheck(); }
  // Drawing on a canvas (PencilKit on macOS, Paint on Windows) needs real mouse input in the foreground,
  // which the helper never does: pen.js / pen-win.js draw (the one place that takes the front), in
  // pixels of the last frame captured.
  async drawFront(app, lines, signal) {
    if (!this.canDraw) throw new Error("drawing is not available on this platform; nothing was drawn");
    if (!this.lastSize(app)) await this.frame(app);
    const size = this.lastSize(app);
    if (!size) throw new Error(`no window of ${app} to draw in`);
    await this.reset();
    // The window the model saw: a second window (a note opened on its own) is drawn in, not the largest.
    return this.pen(app, lines, { size, window: this.windows.get(app) ?? (await this.windowFrame(app)), signal });
  }
}
Object.assign(NativeExecutor.prototype, frameOps, elementOps, lifecycleOps);
export { NativeExecutor as Native };
