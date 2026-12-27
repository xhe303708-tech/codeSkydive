// Per-app action scheduling: lanes, host-wide desk hold, app-key resolution and index ownership.
// Extracted from Runtime so transport/tool code depends on an explicit scheduler instead of fields
// hidden on one large object.
import { Lanes } from "./lanes.js";
import { holdDesk } from "./desk.js";

/** Another agent read or changed the app since this one did: its element indices may point elsewhere now. */
function renumbered(app, prev) {
  return new Error(`${app}'s element indices may have changed: another agent (${prev.label}) read or changed it after you last did, so nothing ran. Observe ${app} again and use the new indices, or click by [x, y] or locate_click.`);
}

export class ActionScheduler {
  /**
   * @param {object} deps
   * @param {any} deps.executor
   * @param {"front"|"all"|null} [deps.desk]
   * @param {string} [deps.deskDir]
   * @param {Lanes} [deps.lanes]
   * @param {(message: string) => void} [deps.log]
   */
  constructor({ executor, desk = null, deskDir, lanes = new Lanes(), log = () => {} }) {
    this.executor = executor;
    this.desk = desk;
    this.deskDir = deskDir;
    this.log = log;
    this.lanes = lanes;
    this.keys = new Map(); // lowercased app -> in-flight lane-key lookup
    this.owners = new Map(); // app key -> {owner, label} of the request that last read or changed it
  }

  // Run one request in its app's lane and drop that app's bindings afterwards. Without an app,
  // with exclusive (a foreground action), or on an executor whose calls cannot overlap
  // (executor.concurrent unset), it runs alone. The built-in agent passes reset: false for the tool
  // calls inside one model turn and ends the turn with endTurn(apps). label names the request in
  // /health; signal (its client's) drops it while it still waits; owner (the agent session) with
  // indexed (the plan clicks AX element indices) refuses indices another agent's read renumbered.
  async run(fn, { reset = true, app = null, exclusive = false, shared = false, label = null, signal = null, owner = null, indexed = false } = {}) {
    const appKey = app && (this.executor.concurrent || owner) ? await this.appKey(app) : null;
    const key = exclusive || this.desk === "all" || !this.executor.concurrent ? null : appKey;
    // The desk comes before the lanes: while another process holds the front, this process's
    // background requests keep running; the lanes then wait only for this process's own work.
    const desk = this.desk === "all" || (this.desk === "front" && exclusive) ? await holdDesk(label ?? "codeskydive request", { dir: this.deskDir, signal }) : null;
    if (desk?.behind) this.log(`desk: ${label} waited ${desk.waitedMs} ms behind ${desk.behind}`);
    try {
      return await this.lanes.run(key, async ({ waitedMs }) => {
        if (waitedMs > 1000) this.log(`queue: ${label ?? app ?? "request"} waited ${waitedMs} ms for its lane`);
        const prev = indexed && owner && appKey ? this.owners.get(appKey) : null;
        if (prev && prev.owner !== owner) throw renumbered(app, prev);
        try { return await fn(); } finally {
          if (owner && appKey) this.owners.set(appKey, { owner, label });
          if (reset) await this.executor.reset(...(key === null ? [] : [app]));
        }
      }, { shared, label, signal });
    } finally { desk?.release(); }
  }

  // The key of an app: its process, so aliases share a lane. Equal names share one lookup; different
  // names resolve in parallel (aliases of one process can enqueue in lookup-completion order).
  appKey(app) {
    const name = String(app).toLowerCase();
    if (this.keys.has(name)) return this.keys.get(name);
    const p = Promise.resolve().then(() => (this.executor.laneKey ? this.executor.laneKey(app) : name))
      .catch(() => name).finally(() => { if (this.keys.get(name) === p) this.keys.delete(name); });
    this.keys.set(name, p);
    return p;
  }

  // End of a built-in agent turn: one reset per app it touched, each in that app's lane.
  async endTurn(apps) {
    if (!this.executor.concurrent) return this.run(async () => {});
    const list = [...new Set(apps.filter(Boolean))];
    await Promise.all(list.map((app) => this.run(async () => {}, { app })));
  }
}
