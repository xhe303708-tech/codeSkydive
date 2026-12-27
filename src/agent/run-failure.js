// The failure a run reports when its planner fails: the apps say what went wrong and what to do next.
// No other model takes over: the user's provider failed, so the run ends with its reason.
import { failureKind } from "./failure.js";
import { LIVE_NAMES, isLocal } from "../status.js";

// The display name of a provider in the sentence: a live service's name (not "1.3.0.0"), else its model, else its name.
const label = (p) => String(LIVE_NAMES[p?.realtime] || p?.model || p?.name || "model");

export class RunFailure {
  // provider: the planner the run starts on. The apps get {reason, from} in the final event's `fallback` field.
  constructor({ provider }) {
    this.provider = provider;
    this.failed = null;
  }

  // The run's planner failed with `err` (not a stop or a steer). Notes the reason for the final event.
  take(err, run) {
    if (this.failed) return;
    const p = this.provider;
    const reason = failureKind(err, [p?.name, p?.model], { local: !!p && isLocal(p) });
    this.failed = { reason, from: label(p) };
    run.code = "model_failed";
    run.rt.log?.(`agent ${run.id} ${p?.name} failed (${reason}: ${String(err?.message ?? err).slice(0, 200)}), told to the user`);
  }

  /** Fields the run's final event carries. */
  final() { return this.failed ? { fallback: this.failed } : {}; }
}
