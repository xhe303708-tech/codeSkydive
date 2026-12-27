// Permission HTTP endpoints (§6.3), mounted in http.js with the GET branches placed before the
// POST-only 405 check:
//   GET  /agent/permission          -> { ok, mode, pending, admin }
//   GET  /agent/permission/pending   -> { ok, pending }
//   POST /agent/permission           { mode }            -> { ok, mode } (400 on invalid mode)
//   POST /agent/permission/decide    { approval_id, allow, scope } -> { ok, allow } (404 unknown)
//   POST /agent/permission/approve   alias of /decide
//   GET  /agent/input-policy         -> { ok, mode, systemInput }
//   POST /agent/input-policy         { mode?, systemInput? } -> { ok, mode, systemInput } (400 invalid)
import { adminControlState, getPermissionMode, MODES, setPermissionMode } from "./permission-policy.js";
import { getBrokerForRuns } from "./permission-broker.js";
import { getInputPolicy, INPUT_MODES, normalizeInputMode, normalizeSystemInput, setInputPolicy, SYSTEM_INPUT_MODES } from "../executor/input-policy.js";
import { readJsonObject } from "../http-body.js";

export { getBrokerForRuns };

const json = (res, code, v) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(v)); };

// Test-only state dir override: explicit opts.stateDir wins, else CODESKYDIVE_PERMISSION_STATE_DIR.
function stateDirOf(opts) { return opts?.stateDir ?? process.env.CODESKYDIVE_PERMISSION_STATE_DIR; }

// Returns true when the route was handled (GET or POST). `body` is the already-parsed JSON body
// for POSTs; when omitted the route reads it from the request itself. `opts`: { stateDir }.
export async function permissionHttpRoute(req, res, url, runs, body, opts = {}) {
  const path = url.pathname;
  const broker = getBrokerForRuns(runs);
  const stateDir = stateDirOf(opts);

  if (req.method === "GET") {
    if (path === "/agent/permission/pending") {
      json(res, 200, { ok: true, pending: broker.list() });
      return true;
    }
    if (path === "/agent/permission") {
      json(res, 200, { ok: true, mode: getPermissionMode({ stateDir }), pending: broker.list(), admin: adminControlState({ stateDir }) });
      return true;
    }
    if (path === "/agent/input-policy") {
      json(res, 200, { ok: true, ...getInputPolicy({ stateDir }) });
      return true;
    }
    return false;
  }

  if (req.method === "POST") {
    let parsed = body;
    if (parsed == null) { try { parsed = await readJsonObject(req); } catch (e) { json(res, e.status ?? 400, { ok: false, error: e.message }); return true; } }
    if (path === "/agent/permission") {
      const mode = parsed?.mode;
      if (!MODES.includes(mode)) {
        json(res, 400, { ok: false, error: `mode must be one of ${MODES.join(", ")}`, valid: MODES });
        return true;
      }
      try {
        setPermissionMode(mode, { stateDir });
        json(res, 200, { ok: true, mode });
      } catch (e) {
        json(res, e.status ?? 400, { ok: false, error: e.message });
      }
      return true;
    }
    if (path === "/agent/permission/decide" || path === "/agent/permission/approve") {
      const decision = broker.decide(parsed ?? {});
      if (!decision.ok) {
        json(res, 404, { ok: false, error: "no pending approval" });
        return true;
      }
      json(res, 200, { ok: true, allow: decision.allow });
      return true;
    }
    if (path === "/agent/input-policy") {
      const patch = {};
      if (parsed?.mode !== undefined) patch.mode = parsed.mode;
      if (parsed?.systemInput !== undefined) patch.systemInput = parsed.systemInput;
      if (patch.mode === undefined && patch.systemInput === undefined) {
        json(res, 400, { ok: false, error: `provide mode (${INPUT_MODES.join(", ")}) or systemInput (${SYSTEM_INPUT_MODES.join(", ")})`, valid: { mode: INPUT_MODES, systemInput: SYSTEM_INPUT_MODES } });
        return true;
      }
      const bad = patch.mode !== undefined && !normalizeInputMode(patch.mode) ? "mode" : patch.systemInput !== undefined && !normalizeSystemInput(patch.systemInput) ? "systemInput" : null;
      if (bad) {
        const valid = bad === "mode" ? INPUT_MODES : SYSTEM_INPUT_MODES;
        json(res, 400, { ok: false, error: `${bad} must be one of ${valid.join(", ")}`, valid });
        return true;
      }
      try {
        setInputPolicy(patch, { stateDir });
        json(res, 200, { ok: true, ...getInputPolicy({ stateDir }) });
      } catch (e) {
        json(res, e.status ?? 400, { ok: false, error: e.message });
      }
      return true;
    }
  }
  return false;
}
