// Shared bench lifecycle: spawn this runner's own isolated helper, connect a recording client,
// open the evidence pack, and tear everything down cleanly in `finally` (end focus session,
// reset, close client, kill helper). No user helper pipe is touched.
import { spawnHelper, connectClient, benchPipe } from "./helper.mjs";
import { createRecordingClient } from "./recording-client.mjs";
import { openRun } from "./bench-evidence.mjs";
import { createAbortGuard } from "./abort-guard.mjs";

export function parseArgs(argv) {
  const out = {};
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) { out[key] = next; i++; }
      else out[key] = true;
    }
  }
  return out;
}

export async function startBench({ benchName, profile = "precision", groundingMode = "local-som-mark", args = {} }) {
  const pipe = args.pipe || benchPipe();
  const helperChild = spawnHelper(pipe);
  const raw = connectClient(pipe);
  // Retry the helper dial until its pipe is up (helper startup takes 200-500 ms); do this BEFORE
  // wrapping in the recording client so the wrapper never sees the initial ENOENT.
  let health;
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      await raw.open({ launch: false });
      health = await raw.call("health", {}, { timeoutMs: 5000 });
      break;
    } catch (e) {
      if (attempt === 99) throw e;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  const evidence = openRun({
    benchName, profile, groundingMode,
    runTimestamp: args["run-timestamp"] || args.runTimestamp,
  });
  const client = createRecordingClient({ client: raw, evidence });
  const guard = createAbortGuard();
  return { client, evidence, guard, args, pipe, helperChild, health, _finished: false, _report: null };
}

// Idempotent: a second call returns the cached report and never resets/corrupts the pack.
export async function finishBench(bench, extra = {}) {
  if (bench._finished) return bench._report;
  const { client, evidence, guard, helperChild } = bench;
  try { await client.call("focus_session", { action: "end", restore: true }, { timeoutMs: 2000 }); } catch { /* ignore */ }
  try { await client.call("reset", {}, { timeoutMs: 2000 }); } catch { /* ignore */ }
  let report;
  try { report = evidence.finalize(extra); } finally {
    try { await Promise.race([client.close(), new Promise((r) => setTimeout(r, 1500))]); } catch { /* ignore */ }
    try { guard.close(); } catch { /* ignore */ }
    try { helperChild.kill(); } catch { /* ignore */ }
  }
  bench._finished = true;
  bench._report = report;
  return report;
}

// Resolve an app name/title/AUMID to a running ResolvedApp; returns reply {pid, window, image?}.
export async function resolveApp(client, app) {
  return client.call("resolve", { app }, { timeoutMs: 8000 });
}
