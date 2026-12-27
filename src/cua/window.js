// A handle to exactly one top-level window. Each observation replaces the window's current
// snapshot; inputs bind the current snapshot's token, capture id, size, window and pid.
import { CuaSnapshot } from "./snapshot.js";
import { actionResultFrom, callOptions, resolvePoint, resolveTarget, sameId, scrollTarget } from "./inputs.js";
import { cuaError, staleSnapshot, windowError } from "./errors.js";

const firstFinite = (...values) => {
  for (const value of values) {
    const n = Number(value);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
};

function keyExpectsRepeat(fn) {
  if (fn.length >= 4) return true;
  const match = /^[^(]*\(([^)]*)\)/.exec(Function.prototype.toString.call(fn));
  if (!match || match[1].includes("...")) return false;
  return match[1].split(",").length >= 4;
}

function returnedWindowId(reply, token = null) {
  if (token) {
    const id = token.hwnd ?? (typeof token.window === "object" ? token.window?.id : token.window);
    if (id != null) return id;
    if (token.window && typeof token.window === "object") {
      const nested = token.window.id ?? token.window.windowId ?? token.window.hwnd ?? token.window.handle;
      if (nested != null) return nested;
    }
  }
  if (!reply || typeof reply !== "object") return null;
  if (reply.windowId != null) return reply.windowId;
  if (reply.window && typeof reply.window === "object") {
    const nested = reply.window.id ?? reply.window.windowId ?? reply.window.hwnd ?? reply.window.handle;
    if (nested != null) return nested;
  }
  if (typeof reply.window === "number" || typeof reply.window === "string") return reply.window;
  return reply.hwnd ?? reply.handle ?? null;
}

function storeDump(executor, app, text) {
  const dumps = executor.dumps;
  if (!dumps) return;
  if (typeof dumps.set === "function") dumps.set(app, text);
  else if (typeof dumps === "object") dumps[app] = text;
}

export class CuaWindow {
  constructor(cua, application, windowId, { opId = null, state = null, title = null, info = null } = {}) {
    this.cua = cua;
    this.application = application;
    this.app = application;
    this.windowId = windowId;
    this.hwnd = windowId;
    this.handle = windowId;
    this.pid = application.pid ?? null;
    this.title = title ?? null;
    this.opId = opId;
    this.lastOpId = opId;
    this.info = info;
    this._state = state ?? { current: null, generation: 0 };
  }

  get snapshot() { return this._state.current; }
  get currentSnapshot() { return this._state.current; }
  get current() { return this._state.current; }

  _requireSnapshot() {
    const snapshot = this._state.current;
    if (!snapshot || snapshot._state !== this._state || !snapshot.isCurrent) {
      throw staleSnapshot(`window ${this.handle} has no current snapshot; call observe() first`);
    }
    return snapshot;
  }

  element(idOrLabel) {
    return this._requireSnapshot().element(idOrLabel);
  }

  async observe(opts = {}) {
    const options = opts && typeof opts === "object" ? opts : {};
    const opId = this.cua._nextOpId();
    this._state.current = null;
    const generation = ++this._state.generation;
    this.lastOpId = opId;
    return this.cua._run(async () => {
      const executor = this.cua.executor;
      const app = this.application.name;
      if (typeof executor.observeFrame !== "function") {
        throw new Error("cua: executor cannot observe frames (observeFrame missing)");
      }
      const { full: _full, axFull: _axFull, ...frameOptions } = options;
      const frame = await executor.observeFrame(app, {
        ...frameOptions,
        window: this.handle,
        pid: this.pid,
        opId,
      });
      if (this._state.generation !== generation) {
        throw staleSnapshot(`observation ${opId} of window ${this.handle} was superseded by a newer observation`);
      }
      if (!frame) throw new Error(`cua: observeFrame(${app}) returned no frame`);
      const rawToken = frame.token ?? null;
      const seenFrameWindow = returnedWindowId(frame, rawToken);
      if (seenFrameWindow != null && !sameId(seenFrameWindow, this.handle)) {
        throw windowError(`window ${this.handle} of ${app} was requested, but the helper captured ${seenFrameWindow}`);
      }
      if (rawToken?.pid != null && this.pid != null && !sameId(rawToken.pid, this.pid)) {
        throw windowError(`window ${this.handle} belongs to pid ${rawToken.pid}, not ${this.pid}`);
      }

      const full = options.full ?? options.axFull ?? true;
      let axReply;
      if (typeof executor.op === "function") {
        const axArgs = { app, full, window: this.handle, pid: this.pid, opId };
        if (options.maxNodes != null) axArgs.max_nodes = options.maxNodes;
        if (options.maxDepth != null) axArgs.max_depth = options.maxDepth;
        axReply = await executor.op("ax", axArgs);
      } else if (typeof executor.ax === "function") {
        const text = await executor.ax(app, full);
        axReply = typeof text === "string" ? { text } : text;
      } else {
        throw new Error("cua: executor cannot read accessibility trees (op/ax missing)");
      }
      if (axReply?.ok === false) throw new Error(`cua: ax failed: ${axReply.error ?? "unknown error"}`);
      const seenAxWindow = returnedWindowId(axReply);
      if (seenAxWindow != null && !sameId(seenAxWindow, this.handle)) {
        throw windowError(`window ${this.handle} of ${app} was requested, but the helper read AX from ${seenAxWindow}`);
      }
      if (this._state.generation !== generation) {
        throw staleSnapshot(`observation ${opId} of window ${this.handle} was superseded by a newer observation`);
      }

      const text = typeof axReply === "string" ? axReply : (axReply?.text ?? "");
      storeDump(executor, app, text);
      const axCaptureId = axReply?.capture_id ?? axReply?.captureId ?? null;
      const snapshotId = rawToken?.id ?? frame.capture_id ?? axCaptureId ?? `local:${opId}`;
      const width = firstFinite(rawToken?.width, frame.width, rawToken?.sourceWidth);
      const height = firstFinite(rawToken?.height, frame.height, rawToken?.sourceHeight);
      const token = {
        ...(rawToken ?? {}),
        id: snapshotId,
        app: rawToken?.app ?? app,
        hwnd: this.handle,
        width,
        height,
        marks: Array.isArray(rawToken?.marks) ? rawToken.marks
          : Array.isArray(frame.marks) ? frame.marks : [],
      };
      if (token.window && typeof token.window === "object") token.window = { ...token.window, id: this.handle };
      else token.window = { id: this.handle };
      const image = frame.png ?? frame.image ?? null;
      const snapshot = new CuaSnapshot({
        id: snapshotId,
        captureId: snapshotId,
        window: this.handle,
        windowHandle: this,
        generation,
        token,
        image,
        text,
        application: this.application,
        opId,
        state: this._state,
        width,
        height,
      });
      if (this._state.generation !== generation) {
        throw staleSnapshot(`observation ${opId} of window ${this.handle} was superseded by a newer observation`);
      }
      this._state.current = snapshot;
      return snapshot;
    });
  }

  async click(target, opts = {}) {
    const snapshot = this._requireSnapshot();
    const resolved = resolveTarget(snapshot, target);
    const opId = this.cua._nextOpId();
    this.lastOpId = opId;
    const callOpts = callOptions(this, snapshot, opts, opId);
    const executor = this.cua.executor;
    if (typeof executor.click !== "function") throw new Error("cua: executor has no click method");
    const reply = await this.cua._run(() => executor.click(this.application.name, resolved.target, callOpts));
    return actionResultFrom(reply, { opId, window: this, snapshot, target: resolved });
  }

  async type(text, opts = {}) {
    const snapshot = this._requireSnapshot();
    if (typeof text !== "string") throw cuaError("invalid-args", "type(text, opts) needs a string");
    const opId = this.cua._nextOpId();
    this.lastOpId = opId;
    const callOpts = callOptions(this, snapshot, opts, opId);
    const executor = this.cua.executor;
    if (typeof executor.type !== "function") throw new Error("cua: executor has no type method");
    const reply = await this.cua._run(() => executor.type(this.application.name, text, callOpts));
    return actionResultFrom(reply, { opId, window: this, snapshot });
  }

  async key(key, opts = {}) {
    const snapshot = this._requireSnapshot();
    const opId = this.cua._nextOpId();
    this.lastOpId = opId;
    const callOpts = callOptions(this, snapshot, opts, opId);
    const repeat = Number.isInteger(opts?.repeat) && opts.repeat > 0 ? opts.repeat : 1;
    const executor = this.cua.executor;
    if (typeof executor.key !== "function") throw new Error("cua: executor has no key method");
    const reply = await this.cua._run(() => (
      repeat > 1 || keyExpectsRepeat(executor.key)
        ? executor.key(this.application.name, key, repeat, callOpts)
        : executor.key(this.application.name, key, callOpts)
    ));
    return actionResultFrom(reply, { opId, window: this, snapshot });
  }

  async drag(from, to, opts = {}) {
    const snapshot = this._requireSnapshot();
    const fromPoint = resolvePoint(snapshot, from, "drag from");
    const toPoint = resolvePoint(snapshot, to, "drag to");
    const opId = this.cua._nextOpId();
    this.lastOpId = opId;
    const callOpts = callOptions(this, snapshot, opts, opId);
    const executor = this.cua.executor;
    if (typeof executor.drag !== "function") throw new Error("cua: executor has no drag method");
    const reply = await this.cua._run(() => executor.drag(this.application.name, fromPoint, toPoint, callOpts));
    return actionResultFrom(reply, { opId, window: this, snapshot });
  }

  async scroll(target, direction = "down", pages = 1, opts = {}) {
    const snapshot = this._requireSnapshot();
    const resolved = resolveTarget(snapshot, target);
    const dragTarget = scrollTarget(resolved);
    const opId = this.cua._nextOpId();
    this.lastOpId = opId;
    const callOpts = callOptions(this, snapshot, opts, opId);
    const executor = this.cua.executor;
    if (typeof executor.scroll !== "function") throw new Error("cua: executor has no scroll method");
    const reply = await this.cua._run(() => (
      executor.scroll(this.application.name, dragTarget, direction, pages, callOpts)
    ));
    return actionResultFrom(reply, { opId, window: this, snapshot, target: resolved });
  }
}
