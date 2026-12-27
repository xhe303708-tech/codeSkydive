// Admin (elevated) control channel: reads/writes `admin-control.json` and keeps a persistent
// NativeClient for the elevated helper pipe. The user toggle (C# side) writes `enabled`/`pipe`/
// `pid`/`startedAt`; Node only updates `healthy`/`integrity`/`updatedAt` after a health check,
// preserving every other field. Never auto-enables.
import { readFileSync, renameSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { platform } from "../../platform/index.js";
import { NativeClient } from "./client.js";

export const ADMIN_FILE = "admin-control.json";
const HEALTH_TTL_MS = 3000;
const DEFAULTS = { enabled: false, pipe: "", pid: 0, startedAt: 0, healthy: false, integrity: "medium", updatedAt: 0 };

export function adminControlPath({ dir } = {}) {
  return join(dir ?? platform.stateDir(), ADMIN_FILE);
}

// Reads the shared status file; missing or malformed -> the defaults above. Never throws.
export function adminControlStatus({ dir } = {}) {
  try {
    const raw = JSON.parse(readFileSync(adminControlPath({ dir }), "utf8"));
    return { ...DEFAULTS, ...(raw && typeof raw === "object" ? raw : {}) };
  } catch {
    return { ...DEFAULTS };
  }
}

// Atomically patches the status file (read-modify-write, other keys kept).
export function writeAdminControlPatch(patch, { dir } = {}) {
  const next = { ...adminControlStatus({ dir }), ...patch, updatedAt: Date.now() };
  const file = adminControlPath({ dir });
  try { mkdirSync(platform.stateDir(), { recursive: true }); } catch { /* exists */ }
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(next));
  renameSync(tmp, file);
  return next;
}

// True when a helper reply/error says the target runs at a higher integrity level (UIPI blocked).
export function isElevatedError(err) {
  const msg = String(err?.message ?? err?.native ?? err ?? "");
  return /permission:\s*elevated/i.test(msg) || err?.code === "ELEVATED_TARGET";
}

// Structured error the HUD can surface with a one-click "authorize admin control" button.
export function elevatedError(app, message) {
  const e = new Error(message || `target ${app} requires an elevated helper`);
  e.code = "ELEVATED_TARGET";
  e.elevated = true;
  e.app = app ?? null;
  return e;
}

// Lazy persistent client for the configured elevated pipe. Constructed only when the file says
// enabled and a pipe is set; never launches a helper (no `launch` callback).
export class AdminChannel {
  constructor({ log = () => {}, createClient } = {}) {
    this.log = log;
    this.createClient = createClient ?? ((path) => new NativeClient({ path, log, launch: null, verify: null, launchWaitMs: 2000 }));
    this.client = null;
    this.checkedAt = 0;
    this.status = adminControlStatus();
  }

  refresh() { this.status = adminControlStatus(); return this.status; }

  // The elevated client when admin control is enabled, else null (medium helper stays on duty).
  async activeClient() {
    const s = this.refresh();
    if (s.enabled !== true || !s.pipe) { this.close(); return null; }
    if (this.client && this.clientPipe !== s.pipe) this.close();
    if (!this.client) { this.client = this.createClient(s.pipe); this.clientPipe = s.pipe; }
    return this.client;
  }

  // Health check, throttled to one per HEALTH_TTL_MS; updates the shared file on the way.
  async healthCheck() {
    const s = this.status;
    if (Date.now() - this.checkedAt < HEALTH_TTL_MS) return s;
    this.checkedAt = Date.now();
    const client = await this.activeClient();
    if (!client) return s;
    try {
      const h = await client.call("health", {}, { timeoutMs: 2500, launch: false });
      this.status = writeAdminControlPatch({
        healthy: true,
        integrity: h.integrity ?? s.integrity,
        ...(Number.isInteger(h.pid) && h.pid > 0 && { pid: h.pid }),
      });
    } catch (e) {
      this.log(`admin: elevated pipe health check failed: ${e.message}`);
      this.close();
      this.status = writeAdminControlPatch({ healthy: false });
    }
    return this.status;
  }

  close() {
    try { this.client?.close(); } catch { /* already gone */ }
    this.client = null;
    this.clientPipe = null;
  }
}
