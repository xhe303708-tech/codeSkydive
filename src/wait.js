// Local wait conditions of a plan: AX text, frame hash or the vision model. The wait polls on this
// machine and the engine returns as soon as its condition holds. The vision call gets the wait's
// remaining time as a real deadline, so a hung model cannot stretch timeout_ms by its own timeout.
import { checkAbort, deadline, raceAbort, sleep } from "./abort.js";

const q = JSON.stringify;

// engine: the plan engine (x, vision, pollMs, lastDumps); app, cond, baseline and the rest as in
// Engine#until. `baseline` is required for screen_changed and must have been captured before the
// action being observed; a missing baseline is an error, never an instant "changed".
export async function until(engine, app, cond, baseline, timeoutMs, signal) {
  const end = Date.now() + timeoutMs;
  let polls = 0;
  let last = "";
  const timeoutError = () => new Error(`condition ${q(cond)} not met in ${timeoutMs} ms (${polls} polls)${last ? `; vision said: ${last}` : ""}`);
  for (;;) {
    checkAbort(signal);
    if (polls > 0 && Date.now() >= end) throw timeoutError();
    polls++;
    if ("ax_contains" in cond || "ax_absent" in cond) {
      const s = await engine.x.ax(app);
      engine.lastDumps.set(app, s);
      if ("ax_contains" in cond ? s.includes(cond.ax_contains) : !s.includes(cond.ax_absent)) return `held after ${polls} poll(s)`;
    } else if (cond.screen_changed) {
      if (baseline == null) throw new Error("screen_changed needs a baseline taken before the screen change; nothing was waited on");
      if ((await engine.x.hash(app)) !== baseline) return `screen changed after ${polls} poll(s)`;
    } else if ("vision" in cond) {
      const frame = await engine.x.frame(app);
      checkAbort(signal);
      const remaining = end - Date.now();
      if (remaining <= 0) throw timeoutError();
      const watch = deadline(signal, remaining);
      try {
        const r = await raceAbort(engine.vision.check(frame, cond.vision, { signal: watch.signal }), watch.signal);
        last = r.raw;
        if (r.yes) return `vision yes after ${polls} poll(s)`;
      } catch (e) {
        // The wait's own clock ran out while the model was answering: report the wait timeout,
        // not the internal abort, and let the dropped response end by itself.
        if (watch.timedOut && !signal?.aborted) throw timeoutError();
        throw e;
      } finally { watch.stop(); }
    } else {
      throw new Error(`unknown condition ${q(cond)}`);
    }
    if (Date.now() >= end) throw timeoutError();
    await sleep(Math.min(engine.pollMs, Math.max(0, end - Date.now())), signal);
  }
}
