// Abort guard: detects an out-of-band user Escape press or an abrupt cursor move away from the
// test's own commanded path. A pluggable `reader` seam lets unit tests inject synthetic events
// without any real input. While a test action is `busy` (click/drag in flight) the cursor-jump
// check is skipped — the test itself is driving the mouse — but Esc stays active at all times.
import { spawn } from "node:child_process";
import { powershellPath } from "./helper.mjs";

export const JUMP_THRESHOLD = 150; // px from last commanded point, after settle window
const SETTLE_MS = 400; // test-driven cursor moves tolerated for this long after a command
const BAND_PX = 40; // tolerated deviation inside the settle window
const POLL_MS = 50;
const ESC = 0x1B;

// Persistent PowerShell reader: one long-lived child emits a 50ms JSON snapshot; the hot path
// reads the cached snapshot instead of spawning a process per check.
function systemReader() {
  let child = null;
  let latest = { esc: false, x: null, y: null };
  let buf = "";
  const ps = [
    "Add-Type -AssemblyName System.Windows.Forms",
    "while($true){",
    "  $down=[System.Windows.Forms.Control]::IsKeyDown([System.Windows.Forms.Keys]::Escape)",
    "  $p=[System.Windows.Forms.Cursor]::Position",
    "  Write-Output ('{\"esc\":'+($down -eq $true)+',\"x\":'+$p.X+',\"y\":'+$p.Y+'}')",
    "  Start-Sleep -Milliseconds 50",
    "}",
  ].join(";");
  function ensure() {
    if (child) return;
    child = spawn(powershellPath(), ["-NoProfile", "-NonInteractive", "-Command", ps],
      { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    child.stdout.on("data", (d) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (line) { try { latest = JSON.parse(line); } catch { /* ignore */ } }
      }
    });
  }
  return {
    escPressed() { ensure(); return !!latest.esc; },
    cursorPos() { ensure(); return { x: latest.x, y: latest.y }; },
    close() { try { child?.kill(); } catch { /* ignore */ } },
  };
}

export function createAbortGuard({ reader = null, jumpThreshold = JUMP_THRESHOLD,
  settleMs = SETTLE_MS, bandPx = BAND_PX } = {}) {
  const r = reader ?? systemReader();
  let lastCommanded = null;
  let commandAt = 0;
  let busy = 0;
  let aborted = false;
  let reason = null;
  let onAbortCb = null;
  let timer = null;

  const dist = (a, b) => (a == null || b == null ? 0 : Math.hypot(a.x - b.x, a.y - b.y));

  function fire(reason) {
    aborted = true; reason = reason;
    onAbortCb?.(reason);
    return { aborted: true, reason };
  }
  function poll() {
    if (aborted) return;
    if (r.escPressed()) fire("user-escape");
  }
  timer = setInterval(poll, POLL_MS);
  timer.unref?.();

  return {
    get aborted() { return aborted; },
    get reason() { return reason; },
    get busy() { return busy > 0; },
    onAbort(cb) { onAbortCb = cb; },

    // Mark the start of a test-driven action (click/drag). Cursor-jump checks are suspended.
    beginAction() { busy++; },
    // End an action; re-baseline the expected cursor to where the reader currently sees it, so a
    // later genuine user move away from there triggers the interrupt.
    endAction() {
      busy = Math.max(0, busy - 1);
      const cur = r.cursorPos();
      if (cur.x != null && cur.y != null) { lastCommanded = { x: cur.x, y: cur.y }; commandAt = Date.now(); }
    },

    // Record the screen point the test just commanded (used when not wrapping an action).
    setCommandedPoint(p) {
      lastCommanded = p ? { x: p.x, y: p.y } : null;
      commandAt = Date.now();
    },

    check() {
      if (aborted) return { aborted, reason };
      if (r.escPressed()) return fire("user-escape");
      if (busy > 0) return { aborted: false, reason: null };
      const cur = r.cursorPos();
      if (lastCommanded && cur.x != null && cur.y != null) {
        const since = Date.now() - commandAt;
        const band = since < settleMs ? bandPx : jumpThreshold;
        if (dist(cur, lastCommanded) > band) return fire("user-mouse-interrupt");
      }
      return { aborted: false, reason: null };
    },

    trigger(r) { return fire(r); },

    close() {
      try { clearInterval(timer); } catch { /* ignore */ }
      try { r.close(); } catch { /* ignore */ }
    },
  };
}

export { ESC };
