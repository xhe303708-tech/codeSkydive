// Futility / oscillation circuit breaker (§6.3, §6.8; SOTA §2.1.5): pure and unit-testable. Counts
// by atomic action (steps unpacked), tracks a short window of `(app, target bucketed, op, screen
// sig)`, and halts on:
//   - the same semantic action repeated `unchangedLimit` (default 3) times with a static screen
//     signature (diffRatio <= sigEpsilon);
//   - a consecutive run of `consecutiveUnchanged` (default 4) unchanged actions;
//   - a Period-1 / Period-2 (...Period-4) cycle repeating `cycleRepetitions` times: the first
//     detection returns `forceStrategyChange: true` once, the next repeat hard-halts;
//   - the global `maxAtomicActions` cap (default 80).
// Thresholds are injectable for Lane 10 tests.

// Rust native reports `effect: "unchanged"`; the SOTA contract also names `"none"`. Both mean no
// visible change and count as an unsuccessful action for the ledger.
const NO_EFFECT = new Set(["none", "unchanged", ""]);
export function isNoEffect(effect) { return NO_EFFECT.has(String(effect ?? "").toLowerCase()); }
const DEFAULTS = {
  maxAtomicActions: 80,
  unchangedLimit: 3,
  consecutiveUnchanged: 4,
  cycleRepetitions: 3,
  maxCyclePeriod: 4,
  sigEpsilon: 0.004,
  windowSize: 24,
  bucketPx: 20,
};

// Flatten a planner action into atomic steps (a `steps` batch counts as its members).
export function unpackActions(action) {
  if (Array.isArray(action)) return action.flatMap(unpackActions);
  if (action && Array.isArray(action.steps)) return action.steps.flatMap(unpackActions);
  return [action];
}

function sigDiff(a, b) {
  if (a == null || b == null) return 1;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return 1;
    let diff = 0;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) diff++;
    return a.length ? diff / a.length : 1;
  }
  return a === b ? 0 : 1;
}

export function createFutilityGuard(opts) {
  const o = { ...DEFAULTS, ...(opts || {}) };
  const history = [];
  let atomicCount = 0;
  let forcedStrategy = false;
  let halted = false;

  function targetKey(a) {
    if (a.mark != null) return `mark:${a.mark}`;
    if (typeof a.x === "number" && typeof a.y === "number") {
      return `pt:${Math.round(a.x / o.bucketPx)}:${Math.round(a.y / o.bucketPx)}`;
    }
    return `desc:${String(a.description || a.label || a.app || "").toLowerCase().slice(0, 40)}`;
  }

  function consecutiveRun(key) {
    let n = 0;
    for (let i = history.length - 1; i >= 0; i--) {
      if (history[i].key !== key) break;
      n++;
    }
    return n;
  }

  function matchesCycle(p, reps) {
    const n = p * reps;
    if (history.length < n) return false;
    const slice = history.slice(-n);
    for (let i = 0; i < n; i++) if (slice[i].key !== slice[i % p].key) return false;
    return true;
  }

  function check(entry) {
    if (atomicCount >= o.maxAtomicActions) {
      return { allow: false, reason: `futility: reached the ${o.maxAtomicActions} atomic-action cap`, repeatCount: 0 };
    }
    const repeatCount = consecutiveRun(entry.key) + 1;
    const prev = history[history.length - 1];
    // Without a screen signature we cannot judge a static screen: treat the run as inconclusive
    // (do not halt on a repeat) rather than assuming the screen is unchanged.
    const sigKnown = prev && entry.sig != null && prev.sig != null;
    const unchanged = sigKnown ? sigDiff(prev.sig, entry.sig) <= o.sigEpsilon : false;

    if (repeatCount >= o.unchangedLimit && unchanged) {
      return { allow: false, reason: `futility: ${repeatCount} identical actions with no visible screen change`, repeatCount };
    }
    if (unchanged && repeatCount >= o.consecutiveUnchanged) {
      return { allow: false, reason: `futility: ${repeatCount} consecutive actions left the screen unchanged`, repeatCount };
    }
    for (let p = 1; p <= o.maxCyclePeriod; p++) {
      if (sigKnown && matchesCycle(p, o.cycleRepetitions)) {
        if (!forcedStrategy) {
          forcedStrategy = true;
          return { allow: true, forceStrategyChange: true, reason: "oscillating between targets: switch approach (use #ID, new coordinates, or scroll).", repeatCount };
        }
        return { allow: false, reason: `futility: repeating a ${p}-step cycle after a strategy change was suggested`, repeatCount };
      }
    }
    return { allow: true, repeatCount };
  }

  // Observe one planner action (steps unpacked internally). `ctx`: { sig, screenHash }.
  function observe(action, ctx) {
    if (halted) return { allow: false, reason: "futility: guard already halted", repeatCount: 0 };
    const atoms = unpackActions(action);
    let result = { allow: true, repeatCount: 0 };
    for (const atom of atoms) {
      atomicCount++;
      const entry = { app: atom.app, key: targetKey(atom), op: atom.kind || atom.tool || atom.action || "act", sig: (ctx && ctx.sig) || atom.sig, hash: ctx && ctx.screenHash };
      result = check(entry);
      if (!result.allow) { halted = true; break; }
      history.push(entry);
      if (history.length > o.windowSize) history.shift();
    }
    return result;
  }

  function analyzeTrace(actions) {
    const events = [];
    for (let i = 0; i < actions.length; i++) {
      const r = observe(actions[i]);
      events.push(r);
      if (!r.allow) return { halted: true, at: i, repeats: r.repeatCount, events };
    }
    return { halted: false, at: -1, repeats: 0, events };
  }

  return { observe, analyzeTrace, atomicCount: () => atomicCount };
}

// Pure analyzer convenience: replay `actions` with a fresh guard.
export function analyzeTraceActions(actions, opts) {
  return createFutilityGuard(opts).analyzeTrace(actions);
}

// --- Fara-style local ledger (SOTA §2.1.5) ----------------------------------

// Two actions target the same spot within `px` pixels (or share the same key/text).
function sameTarget(a, b, px) {
  if (!a || !b) return false;
  if (a.mark != null && b.mark != null) return a.mark === b.mark;
  if (a.element != null && b.element != null) return a.element === b.element;
  if (a.key || b.key) return String(a.key) === String(b.key);
  if (typeof a.text === "string" || typeof b.text === "string") return String(a.text) === String(b.text);
  if (typeof a.x === "number" && typeof b.x === "number" && typeof a.y === "number" && typeof b.y === "number") {
    return Math.abs(a.x - b.x) <= px && Math.abs(a.y - b.y) <= px;
  }
  return false;
}

const LEDGER_DEFAULTS = {
  fineLoopRepetitions: 2,
  fineLoopPx: 12,
  coarseWindow: 4,
  maxFutility: 3,
  sigEpsilon: 0.004,
};

// Local success/loop tracker, zero API calls. `note(action, {effect, sig, screenHash, textDelta})`
// returns the ledger verdict: `{successful, fineLoop, coarseLoop, reflectionNeeded, reflections, allow, hint}`.
// Two consecutive identical zero-effect clicks trigger one reflection; after `maxFutility` futile
// reflections the run hard-stops.
export function createLoopLedger(opts = {}) {
  const o = { ...LEDGER_DEFAULTS, ...opts };
  let last = null;
  let recent = []; // { sig, screenHash }
  let reflections = 0;
  let halted = false;
  let fineStreak = 0;

  function sigSame(a, b) {
    if (a == null || b == null) return false;
    if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => v === b[i]);
    return a === b;
  }

  function note(action, ctx = {}) {
    if (halted) return { successful: false, fineLoop: false, coarseLoop: false, reflectionNeeded: false, reflections, allow: false, hint: "loop breaker already halted" };
    const successful = !isNoEffect(ctx.effect) || !!ctx.textDelta;
    const op = action.kind || action.tool || action.action || "act";

    const fineLoop = !successful && last && sameTarget(action, last, o.fineLoopPx) && op === last.op;
    const coarseWindow = recent.slice(-o.coarseWindow);
    const coarseLoop = !successful && coarseWindow.length >= 2 && coarseWindow.every((s) => sigSame(s.sig, recent[0].sig) && sigSame(s.screenHash, recent[0].screenHash));

    let reflectionNeeded = false, allow = true, hint = "";
    if (fineLoop || coarseLoop) {
      fineStreak++;
      if (reflections < o.maxFutility) {
        reflections++;
        reflectionNeeded = true;
        hint = fineLoop
          ? "Previous action produced no visible change and repeats the same target; change strategy: use a #ID, a new coordinate toward the center, a keyboard shortcut, or scroll — do not repeat the identical click."
          : "The screen has not changed over several steps; re-observe and pick a different target or approach.";
      } else {
        halted = true; allow = false;
        hint = `Stopped after ${o.maxFutility} futile reflections: the task is not progressing; report the current state to the user.`;
      }
    } else if (successful) {
      fineStreak = 0;
    }

    last = { op, ...action };
    recent.push({ sig: ctx.sig, screenHash: ctx.screenHash });
    if (recent.length > o.coarseWindow) recent.shift();

    return { successful, fineLoop, coarseLoop, reflectionNeeded, reflections, allow, hint };
  }

  return { note, halted: () => halted, reflections: () => reflections };
}
