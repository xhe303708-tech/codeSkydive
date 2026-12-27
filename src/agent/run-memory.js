// End-of-run memory: remember the run, persist and compact its thread, schedule the observer, and
// emit the optional local usage record. Extracted from RunManager so run lifecycle is not also the
// memory owner.
import { isLocal } from "../status.js";
import { scheduleObservation } from "./observer.js";

export class RunMemory {
  constructor({ rt, memory, planner }) {
    this.rt = rt;
    this.memory = memory;
    this.planner = planner;
  }

  // One optional local record per built-in run: its outcome and counts, never its words.
  record(run, p) {
    if (!run.result) return;
    // A local planner that refused the connection: the next words go to the MCP agent (reach.js).
    if (isLocal(p) && /fetch failed|ECONNREFUSED/i.test(run.result.text ?? "")) this.planner.reach.mark(p, false);
    const planner = isLocal(p) ? "local" : "byok";
    this.rt.usage?.run({ result: run.result, message: run.endMessage, apps: [...run.appsUsed], planner, at: run.stats.started });
  }

  // Remember the run, free its images and state, and observe the thread in the background.
  after(run, settings, p, limits) {
    const t = run.thread;
    const log = (s) => this.rt.log?.(s);
    try { this.memory.remember(run); } catch (e) { log(`agent: memory not saved: ${e.message}`); }
    try {
      t.save(t);
      t.compact();
      scheduleObservation(t, this.planner.memoryBrain(settings, p), limits, log);
    } catch (e) { log(`agent: observation not started: ${e.message}`); }
    run.release();
  }
}
