// @ts-check
// Composition root for the local service: constructs the long-lived objects and returns them,
// without binding an HTTP port. `src/http.js` owns transport; tests and future transports can build
// the same service graph here instead of copying constructor calls.
import { closeSync, openSync, readSync } from "node:fs";
import { dirname, join } from "node:path";
import { platform } from "./platform/index.js";
import { Runtime } from "./tools.js";
import { RunManager } from "./agent/runs.js";
import { hostOpencodeDecider } from "./channel/opencode.js";
import { VoiceModels } from "./voice/models.js";
import { TokenStore } from "./tokens.js";
import { StateStore, defaultStatePath, defaultLegacyTokensPath } from "./state-store/index.js";
import { startTraces, startLifecycle } from "./telemetry/wire.js";
import { doctorLines } from "./executor/native/doctor.js";
import { VERSION } from "./version.js";

/**
 * @typedef {object} ServiceOptions
 * @property {string} [stateFile] the SQLite state database (default: <state dir>/state.db)
 * @property {string} [tokensFile] legacy tokens.json to import once; without stateFile it selects
 *   the directory for the new state database
 * @property {number} [port] the local HTTP port used by the managed OpenCode decider
 */

const SQLITE_HEADER = "SQLite format 3\0";
/** @param {string} file @returns {boolean} */
const isSqlite = (file) => {
  let fd;
  try {
    fd = openSync(file, "r");
    const header = Buffer.alloc(SQLITE_HEADER.length);
    return readSync(fd, header, 0, header.length, 0) === header.length && header.toString("utf8") === SQLITE_HEADER;
  } catch { return false; } finally { if (fd !== undefined) closeSync(fd); }
};

/**
 * Build the service graph: runtime, runs, voice models, token store, traces and lifecycle.
 * @param {ServiceOptions} [options]
 */
export function createService({ stateFile, tokensFile, port } = {}) {
  const rt = new Runtime(undefined, { desk: "front" }); // foreground requests hold the host-wide desk (desk.js)
  // `tokensFile` is the old option. A legacy JSON file selects <dir>/state.db for the import; a
  // SQLite file already at that path (or a .db name) is accepted as the state database itself.
  const tokensAsState = tokensFile && (isSqlite(tokensFile) || /\.(db|sqlite3?)$/i.test(tokensFile));
  const statePath = stateFile ?? (tokensFile ? (tokensAsState ? tokensFile : join(dirname(tokensFile), "state.db")) : defaultStatePath());
  const stateLog = (/** @type {string} */ m) => rt.log(m);
  let state;
  try {
    state = new StateStore(statePath, {
      log: stateLog,
      legacy: {
        tokens: tokensFile && !tokensAsState ? tokensFile : defaultLegacyTokensPath(statePath),
        memory: join(rt.cfg.logDir, "agent-memory.json"),
        usage: join(rt.cfg.logDir, "usage-queue.jsonl"),
        usagePending: join(rt.cfg.logDir, "usage-pending.jsonl"),
      },
    });
  } catch (e) {
    // A corrupt or blocked database must never keep the service (and its app) from starting.
    rt.log(`state: ${statePath} unavailable (${/** @type {Error} */ (e).message}); using in-memory state`);
    state = new StateStore(":memory:", { legacy: false, log: stateLog });
  }
  // Local run traces (docs/run-traces.md); runs is set below, before the first run.
  /** @type {RunManager | null} */ let runs = null;
  const traces = startTraces(rt, { version: VERSION, lookup: (/** @type {string} */ id) => runs?.runs.get(id) });
  runs = new RunManager(rt, {}, state);
  rt.deciderHost = hostOpencodeDecider(rt, { port: port ?? Number(process.env.CODESKYDIVE_PORT || 18790) });
  rt.points.brain = () => runs.pointBrain(); // point shots sent to "the model" go to the planner (src/point/)
  if (traces) runs.subscribe((/** @type {any} */ ev) => traces.event(ev));
  /** @type {any} */ (rt).lifecycle = startLifecycle(rt, { version: VERSION, check: () => doctorLines(rt.cfg.executor) });
  /** @type {(message: string) => void} */
  const log = (message) => rt.log(message);
  const voice = new VoiceModels({ dir: process.env.CODESKYDIVE_VOICE_DIR || join(platform.stateDir(), "voice"), log: /** @type {any} */ (log) });
  const tokenStore = new TokenStore(state, /** @type {any} */ (log));
  const started = new Date().toISOString();
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    rt.deciderHost?.stop();
    voice.stop();
    runs.active?.stop();
    await rt.executor.close();
    state.close();
    await rt.log.close?.();
  };
  return { rt, runs, voice, tokenStore, traces, state, started, version: VERSION, close };
}
