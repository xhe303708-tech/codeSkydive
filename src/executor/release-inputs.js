// HeldInputRelease counterpart: when a run is stopped (Stop button, hotkey, double Esc, POST
// /agent/stop), ask the Rust helper to release any modifiers / mouse buttons it left pressed.
// launch: false means an idle helper that is not running is never started just for this.
// The Rust side also refuses to emit physical key/button-ups when a game is in the foreground.

export async function releaseHeldInputs(rt, { timeoutMs = 1500 } = {}) {
  try {
    const client = rt?.engine?.x?.client ?? rt?.native?.client ?? rt?.client ?? null;
    if (typeof client?.call !== "function") return { released: false, reason: "no-helper-client" };
    const r = await client.call("release_inputs", {}, { timeoutMs, launch: false });
    return { released: !!r?.released, ...(r ?? {}) };
  } catch (e) {
    return { released: false, error: String(e?.message ?? e) };
  }
}
