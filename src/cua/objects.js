// Explicit application/window objects aligned with DSH CUA. One Cua instance owns a monotonic
// operation sequence and an agent connection owner; app/window/snapshot handles carry operation
// metadata and never silently redirect an explicit window to the app's main window.
import { runWithConnection } from "../executor/connection-context.js";
import { normalizeWindowId, sameId } from "./inputs.js";
import { windowError } from "./errors.js";
import { CuaSnapshot } from "./snapshot.js";
import { CuaWindow } from "./window.js";

export { CuaWindow, CuaSnapshot };

function normalizeOwner(value, fallback) {
  const text = value == null ? "" : String(value).trim();
  return text || fallback;
}

function returnedWindowId(reply) {
  if (!reply || typeof reply !== "object") return null;
  if (reply.windowId != null) return reply.windowId;
  if (reply.window && typeof reply.window === "object") {
    const nested = reply.window.id ?? reply.window.windowId ?? reply.window.hwnd ?? reply.window.handle;
    if (nested != null) return nested;
  }
  if (typeof reply.window === "number" || typeof reply.window === "string") return reply.window;
  return reply.hwnd ?? reply.handle ?? null;
}

async function resolveApplication(executor, name, opId) {
  if (typeof executor.resolveApp === "function") {
    const resolved = await executor.resolveApp(name);
    if (resolved && typeof resolved === "object") return resolved;
  }
  if (typeof executor.op === "function") {
    const reply = await executor.op("resolve", { app: name, opId });
    if (reply?.ok === false) throw new Error(`cua: resolve ${name} failed: ${reply.error ?? "unknown error"}`);
    if (reply && typeof reply === "object") return reply;
  }
  if (typeof executor.client?.call === "function") {
    return executor.client.call("resolve", { app: name, opId });
  }
  throw new Error("cua: executor cannot resolve applications (resolveApp/op missing)");
}

async function verifyWindowForApp(executor, app, handle, opId) {
  const args = { app: app.name, window: handle, pid: app.pid, opId };
  let reply;
  try {
    if (typeof executor.op === "function") {
      reply = await executor.op("window", args, 5000);
    } else if (typeof executor.windowFrame === "function") {
      reply = await executor.windowFrame(app.name, { window: handle, pid: app.pid, opId });
    } else if (typeof executor.hitTest === "function") {
      reply = await executor.hitTest(app.name, { window: handle, pid: app.pid, opId });
    } else if (typeof executor.client?.call === "function") {
      reply = await executor.client.call("window", args);
    } else {
      throw new Error("executor has no window op");
    }
  } catch (e) {
    throw windowError(`window ${handle} of ${app.name} is not available: ${e?.message ?? e}`);
  }
  if (reply == null || reply?.ok === false) {
    throw windowError(`window ${handle} of ${app.name} does not exist or is not accessible` +
      (reply?.error ? `: ${reply.error}` : ""));
  }
  const seen = returnedWindowId(reply);
  if (seen != null && !sameId(seen, handle)) {
    throw windowError(`window ${handle} does not belong to ${app.name} (helper selected ${seen})`);
  }
  if (reply.pid != null && app.pid != null && !sameId(reply.pid, app.pid)) {
    throw windowError(`window ${handle} belongs to pid ${reply.pid}, not ${app.pid}`);
  }
  return reply;
}

export class Cua {
  constructor(executor, opts = {}) {
    if (!executor) throw new TypeError("Cua needs an executor");
    if (typeof opts === "string") opts = { owner: opts };
    this.executor = executor;
    this.owner = normalizeOwner(opts.owner, "cua");
    this._opSeq = 0;
    this._windowStates = new Map();
    this.lastOpId = null;
  }

  _nextOpId() {
    const opId = `${this.owner}:${++this._opSeq}`;
    this.lastOpId = opId;
    return opId;
  }

  _run(fn) {
    return runWithConnection(this.owner, fn);
  }

  _windowHandle(app, handle, { opId = null, title = null, info = null } = {}) {
    const key = `${String(app.name).trim().toLowerCase()}|${app.pid ?? ""}|${String(handle)}`;
    let state = this._windowStates.get(key);
    if (!state) {
      state = { current: null, generation: 0 };
      this._windowStates.set(key, state);
    }
    return new CuaWindow(this, app, handle, { opId, title, info, state });
  }

  async app(name) {
    const requested = name == null ? "" : String(name).trim();
    if (!requested) throw new TypeError("cua.app(name) needs a non-empty app name");
    const opId = this._nextOpId();
    return this._run(async () => {
      const resolved = await resolveApplication(this.executor, requested, opId);
      return new CuaApp(this, resolved, opId);
    });
  }
}

export class CuaApp {
  constructor(cua, resolved = {}, opId = null) {
    this.cua = cua;
    this.opId = opId;
    this.lastOpId = opId;
    this.resolved = resolved;
    this.requestedName = resolved.requestedApp ?? null;
    this.name = resolved.app ?? resolved.image ?? resolved.name ?? resolved.requestedApp ?? "";
    this.image = resolved.image ?? resolved.app ?? resolved.name ?? this.name;
    this.id = this.name;
    this.title = resolved.name ?? resolved.title ?? null;
    this.pid = resolved.pid ?? null;
    this.windowId = normalizeWindowId(resolved.window ?? resolved.windowId ?? resolved.hwnd ?? resolved.handle);
    this.running = resolved.running ?? Boolean(this.pid != null || this.windowId != null);
  }

  get executor() { return this.cua.executor; }

  async window(windowId) {
    const handle = normalizeWindowId(windowId);
    if (handle == null || handle === "") {
      throw windowError("window(windowId) needs an explicit window id");
    }
    const opId = this.cua._nextOpId();
    this.lastOpId = opId;
    return this.cua._run(async () => {
      const info = await verifyWindowForApp(this.executor, this, handle, opId);
      return this.cua._windowHandle(this, handle, { opId, title: info?.title ?? null, info });
    });
  }

  async mainWindow() {
    if (this.windowId != null) return this.window(this.windowId);
    const opId = this.cua._nextOpId();
    this.lastOpId = opId;
    return this.cua._run(async () => {
      let reply;
      try {
        if (typeof this.executor.op === "function") {
          reply = await this.executor.op("window", {
            app: this.name,
            ...(this.pid != null && { pid: this.pid }),
            opId,
          }, 5000);
        } else if (typeof this.executor.windowFrame === "function") {
          reply = await this.executor.windowFrame(this.name, { pid: this.pid, opId });
        } else if (typeof this.executor.client?.call === "function") {
          reply = await this.executor.client.call("window", {
            app: this.name,
            ...(this.pid != null && { pid: this.pid }),
            opId,
          });
        } else {
          throw new Error("executor has no window op");
        }
      } catch (e) {
        throw windowError(`${this.name} has no main window: ${e?.message ?? e}`);
      }
      if (reply == null || reply?.ok === false) {
        throw windowError(`${this.name} has no main window${reply?.error ? `: ${reply.error}` : ""}`);
      }
      const handle = normalizeWindowId(returnedWindowId(reply));
      if (handle == null || handle === "") {
        throw windowError(`${this.name} did not report a main window id`);
      }
      if (reply.pid != null && this.pid != null && !sameId(reply.pid, this.pid)) {
        throw windowError(`main window ${handle} belongs to pid ${reply.pid}, not ${this.pid}`);
      }
      return this.cua._windowHandle(this, handle, { opId, title: reply.title ?? null, info: reply });
    });
  }

  async observe(opts = {}) {
    const win = await this.mainWindow();
    return win.observe(opts);
  }
}

export function createCua(executor, opts = {}) {
  return new Cua(executor, opts);
}
