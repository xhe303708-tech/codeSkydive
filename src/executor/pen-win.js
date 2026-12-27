// Windows foreground drawing overlay and window raise. The native helper has no dedicated pen/cover
// op yet (see native-win/src/win/router.rs), so the overlay is skipped silently: input clicks/types
// must never block or fail on pen success. If a future helper exposes a `pen`/`raise` op, pass the
// executor's op caller as `native` to draw through it instead.
import { join } from "node:path";
import { homedir } from "node:os";
import { mkdirSync, existsSync } from "node:fs";

// Draw `lines` (polyline segments) in the last frame's size on the foreground window.
// Returns {segments, where, skipped}; never throws when the overlay is unavailable.
export async function drawFrontWin(app, lines, { size, window, signal, native } = {}) {
  if (typeof native === "function") {
    try {
      const r = await native("pen", { app, size, window: window?.id, lines });
      return { segments: r?.segments ?? 0, where: "native", ...(r && typeof r === "object" && r) };
    } catch { /* helper lacks the op: fall through to the skip path */ }
  }
  return { segments: 0, where: "skipped: pen overlay unavailable", skipped: true };
}

// Bring the window with the given hwnd to the front. Resolves truthy; never throws.
export async function raiseWin(hwnd, { native } = {}) {
  if (typeof native === "function") {
    try { return (await native("raise", { hwnd }))?.raised ?? true; }
    catch { /* fall through */ }
  }
  return true;
}

// Legacy scratch dir for any caller still importing the overlay path; retained so references
// resolve without the old Add-Type PowerShell dependency.
export const penOverlayDir = () => {
  const dir = join(process.env.LOCALAPPDATA ?? homedir(), "codeSkydive", "pen");
  try { mkdirSync(dir, { recursive: true }); } catch { /* exists */ }
  return dir;
};

export const overlayScriptExists = () => existsSync(join(penOverlayDir(), "overlay.ps1"));
