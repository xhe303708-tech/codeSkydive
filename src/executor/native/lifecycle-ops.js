// App lifecycle operations for the native executor: quit, Start-menu fallback, lane key, reset and
// close. Mixed onto the prototype in native.js.
import { notRunning } from "./quits.js";

const PID_TTL_MS = 10000;

export const lifecycleOps = {
  // Throws when app was quit lately and is still not running, instead of letting the helper start it.
  async notQuit(app) {
    const s = this.quits.since(app);
    if (s === null) return;
    let pid = 0;
    try { ({ pid } = await this.client.call("pid", { app: await this.names.resolve(app) }, { timeoutMs: 3000 })); } catch { /* unknown: treat as not running */ }
    if (pid > 0) this.quits.forget(app);
    else throw notRunning(app, s);
  },

  // Quit app as its Quit menu command does; never launches or force-quits it. Resolves
  // {state: "quit" | "not-running" | "running", name?, waited_ms}; "running" means it is still up
  // after timeoutMs, most likely asking something first.
  async quit(app, timeoutMs = 5000) {
    if (!this.canQuit) throw new Error("quitting an app is not available on this platform yet");
    const r = await this.op("quit", { app, timeout_ms: timeoutMs }, timeoutMs + 5000);
    if (r.state !== "running") {
      this.quits.remember(app, r.name);
      this.pids.delete(String(app));
      this.dumps.delete(app);
      this.captureIds.delete(app);
    }
    return { ...r, waited_ms: timeoutMs };
  },

  // Start menu lookup for `name` (Windows); retries once if an elevated updater settles first.
  async startMenu(op, args, name, timeoutMs, err) {
    this.found.delete(name);
    const id = await this.findApp(name);
    if (!id) throw err;
    const image = /\.exe$/i.test(id) ? id.split(/[\\/]/).pop() : id;
    this.found.set(name, image);
    this.log(`native: ${name} is ${id} (Start menu)`);
    try {
      return await this.client.call(op, { ...args, app: id }, { timeoutMs: Math.max(timeoutMs, 20000) });
    } catch (e) {
      if (image === id || !/permission: elevated|started but showed no window/.test(e.message)) throw e;
      await new Promise((ok) => setTimeout(ok, this.settleMs ?? 3000));
      return this.client.call(op, { ...args, app: image }, { timeoutMs });
    }
  },

  // The lane of an app: its running process, so a name, a bundle id and a path of one app share a
  // lane. An app that is not running, or a helper without the pid op, keys on the name.
  async laneKey(app) {
    const name = String(app);
    const hit = this.pids.get(name);
    if (hit && Date.now() - hit.at < PID_TTL_MS) return hit.key;
    let key = name.toLowerCase();
    try {
      const { pid } = await this.client.call("pid", { app: await this.names.resolve(name) }, { timeoutMs: 3000 });
      if (pid > 0) {
        key = `pid:${pid}`;
        this.pids.set(name, { key, at: Date.now() });
      }
    } catch { /* an older helper or a name it does not know */ }
    return key;
  },

  // End of a request: drop the helper's element and window bindings, of `app` only when given (other
  // apps' requests may still run). Never launches the helper.
  async reset(app) {
    // An owner's channel may be connected while the legacy default channel never was.
    const anyConnected = [...(this.client.channels?.values() ?? [])].some((c) => c.connected);
    if (!this.client.connected && !anyConnected) return;
    try {
      const args = app ? { app: await this.names.resolve(app) } : {};
      await this.client.call("reset", args, { timeoutMs: 5000, launch: false });
    } catch (e) {
      this.log(`native: reset failed: ${e.message}`);
    }
  },

  async close() {
    this.cdp?.close();
    this.admin.close();
    await this.reset();
    this.client.close();
    this.log("native: closed");
  },
};
