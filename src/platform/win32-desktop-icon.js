// Desktop icon positions by label, for the HUD's virtual pointer (open "桌面上的 X" by clicking its
// icon). Explorer keeps the labels and positions in its SysListView32; PowerShell compiles the small
// Win32 probe beside this file and reads only the requested item. Results are cached briefly because
// the desktop layout rarely changes and reading cross-process listview memory is not free.
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";

const PROBE = fileURLToPath(new URL("./win32-desktop-icon-probe.cs", import.meta.url));
const TTL_MS = 15_000;
const cache = new Map();

function readProbe(run, name) {
  return new Promise((resolve) => {
    const script = `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -Path '${PROBE.replaceAll("'", "''")}'
[DeskIconProbe]::Find($env:CODESKYDIVE_ICON_NAME)`;
    run("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
      { timeout: 8000, windowsHide: true, env: { ...process.env, CODESKYDIVE_ICON_NAME: String(name) } },
      (error, stdout) => {
        if (error) { resolve(null); return; }
        const parts = String(stdout || "").trim().split("\t");
        if (parts.length !== 8) { resolve(null); return; }
        const [label, x, y, window, fx, fy, width, height] = parts;
        const nums = [x, y, window, fx, fy, width, height].map(Number);
        if (!nums.every(Number.isFinite)) { resolve(null); return; }
        resolve({ name: label, x: nums[0], y: nums[1], window: nums[2], frame: { x: nums[3], y: nums[4], width: nums[5], height: nums[6] } });
      });
  });
}

/**
 * The desktop icon called `name`: { name, x, y, window, frame } or null. `run`, `platform` and `now`
 * are injectable so the probe can be tested on a non-Windows host.
 */
export async function desktopIcon(name, { run = execFile, platform = process.platform, now = Date.now } = {}) {
  if (platform !== "win32" || !String(name || "").trim()) return null;
  const key = String(name).trim().toLowerCase();
  const hit = cache.get(key);
  if (hit && now() - hit.at <= TTL_MS) return hit.value;
  const value = await readProbe(run, String(name).trim());
  if (value) cache.set(key, { at: now(), value });
  return value;
}

/** Test helper: forget cached desktop positions. */
export function resetDesktopIcons() { cache.clear(); }
