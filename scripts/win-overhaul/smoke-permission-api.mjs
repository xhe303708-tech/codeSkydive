// Live permission API smoke against a local service. Validates the host is loopback, reads the
// current mode, applies a temporary mode, verifies the GET reflects it and the pending list works,
// then restores the original mode in a finally. Coordinator runs this post-integration.
import { parseArgs } from "./lib/smoke-client.mjs";

const args = parseArgs(process.argv.slice(2));
const baseUrl = args.baseUrl || (args.port ? `http://127.0.0.1:${args.port}` : null);
if (!baseUrl) {
  console.error("pass --base-url http://127.0.0.1:<port> or --port <port>");
  process.exit(2);
}

let parsed;
try { parsed = new URL(baseUrl); }
catch { console.error(`invalid base-url: ${baseUrl}`); process.exit(2); }
if (!["127.0.0.1", "localhost"].includes(parsed.hostname)) {
  console.error(`refusing non-loopback host: ${parsed.hostname}`);
  process.exit(2);
}

const MODES = ["always-ask", "ask-risky", "allow-all"];
const tmpMode = "allow-all";
let originalMode = null;
const failures = [];

async function call(method, path, body) {
  const res = await fetch(parsed.origin + path, {
    method,
    headers: { "content-type": "application/json" },
    body: body == null ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON */ }
  return { status: res.status, json, text };
}

async function main() {
  let r = await call("GET", "/agent/permission");
  check(r.status === 200, `GET /agent/permission -> ${r.status}`);
  originalMode = r.json?.mode ?? null;
  check(originalMode == null || MODES.includes(originalMode), `original mode ${originalMode} valid`);

  r = await call("GET", "/agent/permission/pending");
  check(r.status === 200, `GET /agent/permission/pending -> ${r.status}`);
  check(Array.isArray(r.json?.pending), "pending list returned");

  r = await call("POST", "/agent/permission", { mode: tmpMode });
  check(r.status === 200, `POST temporary mode -> ${r.status}`);

  r = await call("GET", "/agent/permission");
  check(r.json?.mode === tmpMode, `GET reflects temporary mode ${r.json?.mode}`);

  r = await call("POST", "/agent/permission", { mode: "bogus" });
  check(r.status === 400, `invalid mode -> ${r.status}`);
}

function check(cond, label) { if (!cond) failures.push(label); }

main()
  .catch((e) => { failures.push(`request failed: ${e.message}`); })
  .finally(async () => {
    if (originalMode && MODES.includes(originalMode)) {
      try { await call("POST", "/agent/permission", { mode: originalMode }); } catch { /* restore best effort */ }
    }
    const result = { baseUrl: parsed.origin, originalMode, failures, ok: failures.length === 0 };
    console.log(JSON.stringify(result));
    process.exit(result.ok ? 0 : 1);
  });
