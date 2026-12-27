// Shared test harness for the Lane 10 win-overhaul unit tests.
// This file must NOT end in `.test.js` (test/run.js globs only `*.test.js`).
import { Readable } from "node:stream";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Dynamic import that resolves to null when the module does not exist yet (Lanes 1-9 are
// landing concurrently). Other load errors propagate so real breakage is still visible.
export async function tryImport(rel, meta) {
  const url = new URL(rel, meta.url);
  try {
    return await import(url.href);
  } catch (e) {
    if (e && (e.code === "ERR_MODULE_NOT_FOUND" || /Cannot find module|ERR_MODULE_NOT_FOUND/.test(e.message ?? ""))) {
      return null;
    }
    throw e;
  }
}

// Build a fake IncomingMessage carrying a JSON body, enough for readJsonObject.
export function makeReq({ method = "GET", path = "/", body = null, headers = {} } = {}) {
  const payload = body == null ? Buffer.alloc(0) : Buffer.from(JSON.stringify(body), "utf8");
  const req = Readable.from([payload]);
  req.method = method;
  req.url = path;
  req.headers = { "content-type": "application/json", ...headers };
  return req;
}

// Build a fake ServerResponse capturing status/headers/body.
export function makeRes() {
  const res = {
    status: 0,
    body: "",
    headers: {},
    wroteHead: false,
    writeHead(code, headers = {}) { res.status = code; res.headers = { ...res.headers, ...headers }; res.wroteHead = true; },
    setHeader(k, v) { res.headers[k] = v; },
    getHeader(k) { return res.headers[k]; },
    write(chunk) { res.body += String(chunk); },
    end(chunk) { if (chunk != null) res.body += String(chunk); res.ended = true; },
  };
  return res;
}

export function resJson(res) {
  if (!res.body) return null;
  try { return JSON.parse(res.body); } catch { return res.body; }
}

export function tmpStateDir(prefix = "osd-win-test-") {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return {
    dir,
    cleanup() { try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } },
  };
}

// Pick the first present export from a module map, so tests tolerate minor naming drift.
export function pick(mod, names) {
  for (const n of names) if (mod && mod[n] != null) return mod[n];
  return undefined;
}
