// Fast local readiness check before turn 1 of an AgentRun so missing permissions or an unready
// Windows/macOS helper fail before the planner spends a model turn.
// A successful check is reused for a short window (keyed by the live helper client): the helper
// and its pipe stay warm across quick voice takes, so a second health RPC before every run only
// adds a round trip. A failure is never cached; readiness is rechecked on the next run.
const READY_TTL_MS = 15_000;
const recentReady = new WeakMap(); // helper client -> { at, platform }

export function preflightFor(rt, hasFakePlanner, platform = process.platform) {
  if (rt?.preflight) return () => rt.preflight();
  const client = rt?.engine?.x?.client;
  if (!client || hasFakePlanner) return null;
  return async () => {
    const hit = recentReady.get(client);
    if (hit && hit.platform === platform && Date.now() - hit.at < READY_TTL_MS) return { ok: true };
    let h;
    try { h = await client.call("health", {}, { timeoutMs: 2500 }); }
    catch (e) { return { ok: false, code: "not_ready", message: `codeSkydive helper is not ready (${e.message}). Open Setup to check your environment.` }; }
    if (platform === "win32") {
      if (h?.interactive === false) return { ok: false, code: "permission", message: "codeSkydive is running in a non-interactive session. Launch it from your signed-in Windows desktop." };
      if (h?.integrity && h.integrity !== "medium" && h.integrity !== "high") return { ok: false, code: "permission", message: `codeSkydive is running at ${h.integrity} integrity. Launch it from your signed-in Windows desktop.` };
    }
    recentReady.set(client, { at: Date.now(), platform });
    return { ok: true };
  };
}
