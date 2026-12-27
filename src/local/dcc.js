// Device-Cloud Collaboration policy (contract v2 section 6.8). Three selectable modes:
//
//   dcc-hybrid (default)        cloud planner + local perception/grounding snap + local monitor
//                               self-recovery; cloud escalation only after the local ladder is
//                               exhausted and the privacy guard clears.
//   cloud-plan-local-perceive   cloud plans; the PC perceives, grounds and verifies locally.
//   local-only                  no cloud planner at all; stuck after two local strategies asks the user.
//
// The cloud plan function and privacy check are injected (`cloudPlan`, `privacyCheck`), so nothing
// here reaches a network or calls a provider. A blocked privacy context fails closed: cloud upload is
// refused rather than risk leaking a password field or private screen.

import { inspectPrivacy } from "./privacy-guard.js";

export const MODES = ["dcc-hybrid", "cloud-plan-local-perceive", "local-only"];
const MAX_LOCAL_STRATEGIES = 2;
const SUMMARY_LIMIT = 600;

/**
 * Build the compact Error Summary sent with a cloud escalation. Hard-capped at 600 chars: failed
 * action JSON, last verification, last three distinct steps, focused control label/role, expected vs
 * observed.
 */
export function buildErrorSummary({ action, verification, steps = [], focus, expected, observed }) {
  const lines = [
    `action=${safeJson(action)}`,
    `verification=${verification ?? "n/a"}`,
    `steps=${steps.slice(-3).join(" → ")}`,
    `focus=${focus?.label ?? "?"} (${focus?.role ?? "?"})`,
    `expected=${expected ?? "n/a"} observed=${observed ?? "n/a"}`,
  ];
  let text = lines.join(" | ");
  if (text.length > SUMMARY_LIMIT) text = text.slice(0, SUMMARY_LIMIT - 1) + "…";
  return text;
}

function safeJson(value) {
  try { return JSON.stringify(value); } catch { return String(value); }
}

export function createDccPolicy(deps = {}) {
  const { getMode = () => "dcc-hybrid", perceive, verify, privacyCheck, localGround, cloudPlan, log = () => {} } = deps;

  const privacy = (ctx) => (privacyCheck ? privacyCheck(ctx) : inspectPrivacy(ctx));

  return {
    mode: getMode,

    /**
     * Gate a cloud request before it leaves the PC. Local-only refuses outright; a blocked privacy
     * context fails closed.
     * @returns {{allow:boolean, reason:string, sensitiveWindows?:Array}}
     */
    beforeCloudRequest(ctx = {}) {
      if (getMode() === "local-only") {
        return { allow: false, reason: "local-only mode: cloud plan disabled" };
      }
      const check = privacy(ctx);
      if (check.blocked) {
        return { allow: false, reason: check.reason, sensitiveWindows: check.sensitiveWindows };
      }
      return { allow: true };
    },

    /** Strip any cloud plan in local-only mode; other modes pass the result through. */
    wrapTurnPlan(planResult) {
      if (getMode() === "local-only") return { ...(planResult ?? {}), cloudPlan: null, localOnly: true };
      return planResult;
    },

    /**
     * Evaluate an action after its snapshot. Runs the local recovery ladder; escalates only when the
     * ladder is exhausted and privacy is clean.
     *
     * @param {object} action
     * @param {object} beforeSnap
     * @param {object} afterSnap
     * @param {{steps?:Array, focus?:object, expected?:string, observed?:string, retries?:number}} [state]
     */
    afterAction(action, beforeSnap, afterSnap, state = {}) {
      const verification = verify ? verify(beforeSnap, afterSnap, {}) : null;
      const progress = verification?.progress ?? "unknown";
      const retries = state.retries ?? 0;

      if (progress === "changed") {
        return { progress, expectedMet: verification?.expectedMet, escalate: false, retry: false };
      }

      // Local recovery ladder: re-perceive / zoom / retry, up to two distinct strategies.
      if (retries < MAX_LOCAL_STRATEGIES) {
        return {
          progress, expectedMet: verification?.expectedMet, escalate: false, retry: true,
          reason: "local retry available",
        };
      }

      const gate = this.beforeCloudRequest({
        uiaFocused: afterSnap?.uiaFocused ?? afterSnap?.focus ?? state.focus ?? null,
        windowTitle: afterSnap?.windowTitle, processName: afterSnap?.processName,
      });
      if (!gate.allow) {
        return { progress, expectedMet: false, escalate: false, askUser: true, reason: gate.reason };
      }

      const summary = buildErrorSummary({
        action, verification: verification?.signalDetail, steps: state.steps ?? [],
        focus: state.focus ?? afterSnap?.focus, expected: state.expected, observed: state.observed,
      });
      return {
        progress, expectedMet: verification?.expectedMet, escalate: true, retry: false,
        summary, screenshot: afterSnap?.frame ? "one fresh local-window screenshot" : null,
      };
    },

    /**
     * Local-first plan: in hybrid/local-only modes the local ground step runs first; a cloud plan is
     * only handed out after the gate clears. Returns `{source, point, plan, askUser}`.
     */
    async plan(target, context = {}) {
      const mode = getMode();
      if (mode === "local-only") {
        const local = localGround ? await localGround(target, context) : null;
        if (local) return { source: "local", point: local.point, plan: null };
        return { source: null, plan: null, askUser: true, reason: "no local match; local-only mode" };
      }

      const local = localGround ? await localGround(target, context) : null;
      if (local?.point) return { source: "local", point: local.point, plan: null };

      const gate = this.beforeCloudRequest({
        uiaFocused: context?.uiaFocused ?? context?.focus ?? null,
        windowTitle: context?.windowTitle, processName: context?.processName,
      });
      if (!gate.allow) return { source: null, plan: null, askUser: true, reason: gate.reason };

      const plan = cloudPlan ? await cloudPlan(target, context) : null;
      return { source: "cloud", point: null, plan };
    },
  };
}
