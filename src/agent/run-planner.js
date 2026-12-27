// Picks the provider and builds the planner brain for a run, observer, point shot or intent check.
// Keeps provider reachability, live video, user picks and brain construction apart from run lifecycle.
import { ChatBrain, recentFirstTokenMs } from "./chat.js";
import { RealtimeBrain } from "./realtime.js";
import { DoubaoBrain } from "./doubao.js";
import { agentSettings, plannerConfig } from "./settings.js";
import { Reach } from "./reach.js";
import { plannerName as pickPlanner } from "./planner-pick.js";
import { isLocal } from "../status.js";

// A first token slower than this cannot produce a verdict inside the apps' 2 s budget (and the
// server's intent timeout is shorter still), so the gate falls back to accepting the take at once.
export const INTENT_SLOW_MS = 1200;

export class RunPlanner {
  // brains (tests): { planner(provider) -> brain, point() -> brain, memory() -> brain, intent() -> brain }.
  // hearVoice(brain, message): sends a realtime brain's audio to the spoken feedback (voiceout.js).
  constructor({ rt, brains = {}, hearVoice = () => {} }) {
    this.rt = rt;
    this.brains = brains;
    this.reach = new Reach(); // is the local planner's server up? (reach.js)
    this.hearVoice = hearVoice;
  }

  provider(name, settings = {}) {
    const cfg = this.rt.cfg;
    const wanted = name ?? this.plannerName(settings);
    const p = cfg.providers.find((x) => x.name === wanted);
    if (!p) throw new Error(`unknown provider "${wanted}"`);
    return p;
  }

  // The planner provider when the run names none (planner-pick.js): live video, a pick in the command bar,
  // a model the user set up, else the configured provider.
  plannerName(settings = {}) { return pickPlanner(this.rt, settings, this.reach); }

  // false when the planner is a local model whose server does not answer (none installed): "auto"
  // then hands the words to the MCP agent, and the observer and intent check go without a model.
  plannerUsable(settings = {}) {
    if (this.brains.planner) return true;
    try { return this.reach.usable(this.provider(undefined, settings)); } catch { return false; }
  }

  brain(p, settings = {}) {
    if (this.brains.planner) return this.brains.planner(p);
    if (p.realtime) {
      if (!(settings.realtime ?? this.rt.cfg.agent?.realtime)) throw new Error(`provider "${p.name}" is a realtime brain; enable agent.realtime in the config first`);
      const b = p.realtime === "doubao" ? new DoubaoBrain(p) : new RealtimeBrain(p);
      return Object.assign(b, { onVoice: (v) => this.hearVoice(b, v) }); // its own voice is the spoken feedback
    }
    const b = new ChatBrain(plannerConfig(p, settings));
    // Remote planners answer the verdict request in parallel with the planner's next turn
    // (verify.js prefetch); local single-slot servers would only serialize the two calls.
    return Object.assign(b, { concurrentJudge: !isLocal(p) });
  }

  // The planner as a plain chat model, for point shots sent to "the model" (src/point/forward.js): null when
  // the planner is realtime or unreachable.
  pointBrain(settings = agentSettings(this.rt)) {
    if (this.brains.point) return this.brains.point();
    try {
      const p = this.provider(undefined, settings);
      if (!p || p.realtime || !this.reach.usable(p)) return null;
      return new ChatBrain({ ...plannerConfig(p, { reasoning: "off" }), agentMaxTokens: 1024 });
    } catch { return null; }
  }

  // Observer and reflector: agent.memoryProvider, else the planner's provider (not a realtime one).
  memoryBrain(settings, planner) {
    if (this.brains.memory) return this.brains.memory();
    if (!this.plannerUsable(settings)) return null;
    const p = this.rt.cfg.providers.find((x) => x.name === (settings.memoryProvider ?? planner.name));
    if (!p || p.realtime) return null;
    return new ChatBrain({ ...plannerConfig(p, { reasoning: "off" }), agentMaxTokens: 2048 });
  }

  // The brain for a voice-take intent check: the memory provider, else the planner's, with reasoning off.
  // options { rewrite }: ask for the cleaned-up take too. null when no model can be built.
  intentBrain(options = {}) {
    if (this.brains.intent) return this.brains.intent();
    try {
      const settings = agentSettings(this.rt);
      const planner = this.provider(undefined, settings);
      const p = this.rt.cfg.providers.find((x) => x.name === (settings.memoryProvider ?? planner.name));
      const cfg = p && !p.realtime && this.reach.usable(p) ? plannerConfig(p, { reasoning: "off" }) : null;
      const recent = cfg ? recentFirstTokenMs(cfg) : null;
      if (recent != null && recent > INTENT_SLOW_MS) {
        this.rt.log?.(`agent: intent check skipped (last first token ${Math.round(recent)} ms > ${INTENT_SLOW_MS} ms)`);
        return null;
      }
      // temperature 0: the same take gets the same verdict (a sampled "false" once dropped a clear command).
      const extra = { ...(cfg?.agentExtraBody ?? cfg?.extraBody ?? {}), temperature: 0 };
      if (cfg) return new ChatBrain({ ...cfg, agentExtraBody: extra, agentMaxTokens: options.rewrite ? 1024 : 256, timeoutMs: 10000 });
    } catch (e) { this.rt.log?.(`agent: intent check has no model: ${e.message}`); }
    return null;
  }
}
