// Settings validation and shared errors for the model-pack manager. Kept separate so the manager
// stays under the per-file line limit.
import { existsSync, readdirSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";

export class SettingsError extends Error {
  constructor(status, message) { super(message); this.name = "SettingsError"; this.status = status; }
}

const CHOICES = {
  mirrorMode: ["auto", "official", "china"],
  idleMinutes: [0, 5, 10, 30],
  mode: ["dcc-hybrid", "cloud-plan-local-perceive", "local-only"],
};

const STRING_KEYS = ["storageDir", "customLocalBaseUrl", "customLocalApiKey"];
const BOOL_KEYS = ["enableLocalGrounding", "enableLocalMonitor", "replayCacheEnabled"];

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

/** A custom local endpoint must be plain http on a loopback host; anything else is rejected. */
function validLoopbackUrl(value) {
  try {
    const u = new URL(value);
    if (u.protocol !== "http:") return false;
    const host = u.hostname.toLowerCase().replace(/\.$/, "");
    return LOOPBACK_HOSTS.has(host);
  } catch { return false; }
}

/** `storageDir` must be an absolute local fixed-drive path; UNC shares and URLs are rejected. */
function validStorageDir(value) {
  if (typeof value !== "string") return false;
  const v = value.trim();
  if (!v) return false;
  if (/^[a-z]+:\/\//i.test(v)) return false; // looks like a URL
  if (v.startsWith("\\\\")) return false; // UNC share
  return isAbsolute(v);
}

/** Validate a settings patch; throw SettingsError(400) on an unknown or invalid field. */
export function validatedSettings(patch) {
  const out = {};
  for (const [key, value] of Object.entries(patch ?? {})) {
    if (CHOICES[key]) {
      if (!CHOICES[key].includes(value)) throw new SettingsError(400, `${key} must be one of ${CHOICES[key].join(", ")}`);
      out[key] = value;
    } else if (key === "storageDir") {
      if (value == null || value === "") { out.storageDir = null; continue; }
      if (!validStorageDir(value)) throw new SettingsError(400, "storageDir must be an absolute local path");
      out.storageDir = String(value).trim();
    } else if (key === "customLocalBaseUrl") {
      if (value == null || value === "") { out.customLocalBaseUrl = null; continue; }
      if (!validLoopbackUrl(value)) throw new SettingsError(400, "customLocalBaseUrl must be a loopback http endpoint");
      out.customLocalBaseUrl = String(value).replace(/\/+$/, "");
    } else if (STRING_KEYS.includes(key)) {
      if (value != null && typeof value !== "string") throw new SettingsError(400, `${key} must be a string`);
      out[key] = value;
    } else if (BOOL_KEYS.includes(key)) {
      if (typeof value !== "boolean") throw new SettingsError(400, `${key} must be boolean`);
      out[key] = value;
    } else {
      throw new SettingsError(400, `unknown setting: ${key}`);
    }
  }
  return out;
}

/** Recursive on-disk size of a directory in bytes; missing/inaccessible paths report 0. */
export function dirSizeBytes(dir) {
  let total = 0;
  const walk = (d) => {
    let entries;
    try { entries = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const ent of entries) {
      const p = join(d, ent.name);
      try {
        if (ent.isDirectory()) walk(p);
        else if (ent.isFile()) total += statSync(p).size;
      } catch { /* skip unreadable entry */ }
    }
  };
  if (existsSync(dir)) walk(dir);
  return total;
}
