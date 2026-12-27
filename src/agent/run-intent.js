// The voice-take gate: decides whether a take is an instruction for the agent and can return the take
// cleaned up (intent.js). Uses the memory provider, else the planner's, and holds a left-out take so the
// next one can continue it.
import { HeldTake, classifyIntent } from "./intent.js";
import { localDirectIntent } from "./local-intent.js";

// After the intent model fails or times out, do not spend the budget on it again for this long:
// the fallback already accepts the take, so a retry only adds delay. The model is tried again
// after the cooldown (a provider that came back can resume filtering chatter).
export const INTENT_COOLDOWN_MS = 15_000;

export class RunIntent {
  // active(): the current run; memory: AgentMemory for the last answer when no run is active.
  constructor({ rt, planner, early, memory, active = () => null }) {
    Object.assign(this, { rt, planner, early, memory, active });
    this.heldTake = new HeldTake(); // a voice take left out, which the next one may continue (intent.js)
    this.modelCooldownUntil = 0;
  }

  // Is a voice take meant for the agent? The task in progress and the agent's last reply give it context.
  async check(text, options = {}) {
    if (this.early.matching(text)) {
      this.rt.log?.("agent intent instruction by early action 0ms");
      return { instruction: true, reason: "its first words were already acted on", by: "early" };
    }
    const t0 = Date.now();
    const before = this.heldTake.take();
    // Clear imperatives ("嗯，打开浏览器", "click the blue button") need no model: the gate would
    // only burn its timeout on a slow provider and accept the take through the fallback anyway.
    // `options.local` opts in (the HTTP voice route); direct API callers and unit tests keep the
    // model path. Local apps also skip their own direct actions before calling this route.
    if (options.local === true) {
      const fast = localDirectIntent(text);
      if (fast) {
        const verdict = options.rewrite ? { ...fast, text: String(text).trim() } : fast;
        this.rt.log?.("agent intent instruction by fastpath 0ms");
        return verdict;
      }
    }
    const cooling = this.modelCooldownUntil > Date.now();
    const brain = cooling ? null : this.planner.intentBrain(options);
    const a = this.active();
    const running = a && !a.result ? (a.said ?? [a.instruction]).join(" / ") : null;
    const lastAnswer = a?.result?.text ?? this.memory.load().at(-1)?.answer ?? null;
    const verdict = cooling
      ? { instruction: true, reason: "intent model failed recently", by: "fallback" }
      : await classifyIntent(brain, text, { running, lastAnswer, before }, options);
    if (!verdict.instruction && verdict.by === "model") this.heldTake.hold(text);
    if (!cooling && brain && verdict.by === "fallback") this.modelCooldownUntil = Date.now() + INTENT_COOLDOWN_MS;
    this.rt.log?.(`agent intent ${verdict.instruction ? "instruction" : "ignored"} by ${verdict.by} ${Date.now() - t0}ms${verdict.text !== undefined && verdict.text !== text.trim() ? " (rewritten)" : ""}${verdict.joined ? " (joined with the take before)" : ""}${verdict.by === "fallback" ? ` (${verdict.reason})` : ""}`);
    return verdict;
  }
}
