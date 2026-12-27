// Permission broker (§6.3): sits between the action execution boundary and the three-tier policy.
// `request` evaluates the action; an `allow`/`deny` verdict resolves immediately, an `ask` verdict
// opens a pending approval, emits a `permission_request` event for the HUD and waits for either a
// `decide` call, the run abort signal, or the timeout. Session-scoped approvals are remembered per
// run id.
import { randomUUID } from "node:crypto";
import { evaluatePermission, getPermissionMode } from "./permission-policy.js";

export function createPermissionBroker({ timeoutMs = 45000, emitEvent, policyDir } = {}) {
  const pending = new Map(); // approval_id -> entry
  const grants = new Map(); // runId -> Set<category> (insertion-ordered for bounded LRU eviction)
  const grantUsedAt = new Map(); // runId -> last used ms (idle session grants expire after 30 min)
  const GRANT_TTL_MS = 30 * 60 * 1000, GRANT_MAX_RUNS = 64;
  const SESSION_SCOPES = new Set(["session", "allow_session", "allow-session"]); // HUD sends "session"; API alias "allow_session"

  const emit = (ev) => { try { emitEvent?.(ev); } catch { /* HUD hook must never break a run */ } };

  function pruneGrants(now = Date.now()) {
    for (const [id, ts] of grantUsedAt) {
      if (now - ts > GRANT_TTL_MS) { grants.delete(id); grantUsedAt.delete(id); }
    }
    while (grants.size > GRANT_MAX_RUNS) {
      const oldest = grants.keys().next().value;
      grants.delete(oldest);
      grantUsedAt.delete(oldest);
    }
  }

  function sessionSet(runId) {
    if (!runId) return null;
    let set = grants.get(runId);
    if (!set) {
      pruneGrants();
      if (grants.size >= GRANT_MAX_RUNS) {
        const oldest = grants.keys().next().value;
        grants.delete(oldest); grantUsedAt.delete(oldest);
      }
      set = new Set(); grants.set(runId, set);
    } else {
      grants.delete(runId); grants.set(runId, set); // refresh LRU position
    }
    grantUsedAt.set(runId, Date.now());
    return set;
  }

  function settle(approvalId, result) {
    const entry = pending.get(approvalId);
    if (!entry) return;
    pending.delete(approvalId);
    clearTimeout(entry.timer);
    entry.signal?.removeEventListener?.("abort", entry.onAbort);
    entry.resolve(result);
    emit({ type: "permission_resolved", approval_id: approvalId, run_id: entry.preview.run_id, allow: !!result.allow, reason: result.reason ?? null });
  }

  // Ask the policy for one action. `context`: { runId, signal }.
  // Returns `{ allow: true }` or `{ allow: false, reason }`.
  function request(action, context = {}) {
    const runId = context.runId ?? null;
    const sessionAllowed = runId && grants.get(runId) ? sessionSet(runId) : undefined;
    const stateDir = policyDir ?? process.env.CODESKYDIVE_PERMISSION_STATE_DIR;
    const evaluation = evaluatePermission(action, { stateDir, sessionAllowed });
    if (evaluation.decision !== "ask") {
      return evaluation.decision === "allow"
        ? Promise.resolve({ allow: true })
        : Promise.resolve({ allow: false, reason: evaluation.reason });
    }
    const approvalId = randomUUID();
    const now = Date.now();
    const preview = {
      app: action.app ?? null,
      actionKind: action.kind || action.tool || action.action || "act",
      label: action.label ?? action.description ?? null,
      description: action.description ?? action.label ?? null,
      x: typeof action.x === "number" ? action.x : null,
      y: typeof action.y === "number" ? action.y : null,
      screenX: typeof action.screenX === "number" ? action.screenX : null,
      screenY: typeof action.screenY === "number" ? action.screenY : null,
      risk: evaluation.risk,
      reason: evaluation.reason,
      mode: getPermissionMode({ stateDir }),
      category: evaluation.category,
      timeoutSeconds: Math.round(timeoutMs / 1000),
      run_id: runId,
    };
    return new Promise((promiseResolve) => {
      const entry = { resolve: promiseResolve, preview, timer: null, onAbort: null, signal: context.signal };
      pending.set(approvalId, entry);
      entry.onAbort = () => settle(approvalId, { allow: false, reason: "aborted" });
      if (context.signal) {
        if (context.signal.aborted) return settle(approvalId, { allow: false, reason: "aborted" });
        context.signal.addEventListener("abort", entry.onAbort, { once: true });
      }
      entry.timer = setTimeout(() => settle(approvalId, { allow: false, reason: "approval timed out" }), timeoutMs);
      emit({ type: "permission_request", approval_id: approvalId, run_id: runId, ...preview, created_at: now, expires_at: now + timeoutMs });
    });
  }

  // Resolve a pending approval. `scope`: "once" (default), "session" / "allow_session" grants the
  // category for the rest of this run. Returns `{ ok: true, allow }` or `{ ok: false, reason }`.
  function decide({ approval_id, allow, scope } = {}) {
    const entry = pending.get(approval_id);
    if (!entry) return { ok: false, reason: "no pending approval" };
    const granted = !!allow;
    if (granted && SESSION_SCOPES.has(scope) && entry.preview.run_id && entry.preview.risk !== "protected") {
      sessionSet(entry.preview.run_id)?.add(entry.preview.category);
    }
    settle(approval_id, { allow: granted });
    return { ok: true, allow: granted };
  }

  // Snapshot of pending approvals (preview objects, including id and timestamps).
  function list() {
    return [...pending.entries()].map(([approval_id, e]) => ({ approval_id, ...e.preview }));
  }

  // Reject every pending approval (run stopped / reset). Cleanup must never be blocked behind a
  // prompt.
  function cancelAll(reason = "run stopped") {
    for (const id of [...pending.keys()]) settle(id, { allow: false, reason });
  }

  // Reject only pending approvals belonging to `runId`; other runs' prompts stay pending.
  function cancelRun(runId, reason = "run stopped") {
    if (!runId) return 0;
    let count = 0;
    for (const [id, entry] of [...pending.entries()]) {
      if (entry.preview.run_id === runId) { settle(id, { allow: false, reason }); count++; }
    }
    return count;
  }

  // Release a finished run's session grants immediately.
  function releaseRun(runId) {
    if (!runId) return;
    grants.delete(runId);
    grantUsedAt.delete(runId);
  }

  // Test seam: categories granted for a run.
  function grantedFor(runId) { return grants.get(runId) ?? new Set(); }

  return { request, decide, list, cancelAll, cancelRun, releaseRun, grantedFor, _pending: pending };
}

// WeakMap-keyed broker per runs manager; the emit hook bridges to the runs event log.
const brokers = new WeakMap();
let fallback = null;

export function getBrokerForRuns(runs) {
  if (!runs) {
    if (!fallback) fallback = createPermissionBroker({});
    return fallback;
  }
  let broker = brokers.get(runs);
  if (!broker) {
    broker = createPermissionBroker({ emitEvent: (ev) => runs.publish?.(ev) });
    brokers.set(runs, broker);
  }
  return broker;
}
