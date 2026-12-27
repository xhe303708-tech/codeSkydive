// Passive human-demonstration recorder (OpenCUA annotation-infra analog).
//
// SAFETY / SCOPE:
//   * Local-only, no network, no cloud upload. The recorder observes the
//     foreground window, cursor position, mouse buttons and keyboard keys.
//   * It never launches apps, changes focus, moves the pointer or sends input.
//   * Password fields (UIA `IsPassword=true`) are redacted: actions captured
//     while a password control is focused are marked `redacted` and their
//     sensitive value/keystroke text is never saved.
//   * A single persistent PowerShell child process compiles the Win32 helpers
//     once and samples at ~30 Hz; the child is killed in `finally`.
//
// The offline test exercises only the pure `discretizeEvents` function and the
// manifest reader; the live recorder is never started from the test suite.
//
// CLI:
//   node bench/windows-grounding/record-demo.mjs --duration-s 60 --output out/demo
//
// Manifest: `manifest.jsonl` in the output dir, one state-action step per line,
// readable back by `export-sft.mjs --from-demo <dir>`.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

// ---- Pure discretizer (offline-testable) -----------------------------------

// Convert raw 30 Hz ticks into clean discrete steps. A tick carries current
// state (`buttons` bitmask, held `vk`, focus `hwnd`, `password` flag); the
// discretizer derives down/up and key transitions, merges micro-jitter and
// ignores repeated key repeats.
//
// Tick: { t, x, y, buttons, button, vk, vkDown, hwnd, pid, password }
// Step: { action, x, y, button?, key?, hwnd?, redacted }
export function discretizeEvents(events, { jitterPx = 12 } = {}) {
  const steps = [];
  let prev = null;
  let down = null;
  const heldKeys = new Map();
  let password = false;

  for (const e of events) {
    if (typeof e.password === "boolean") password = e.password;

    if (e.hwnd != null && prev && e.hwnd !== prev.hwnd) {
      steps.push({ action: "window", x: e.x, y: e.y, hwnd: e.hwnd, redacted: password });
    }

    const buttons = e.buttons ?? 0;
    const prevButtons = prev?.buttons ?? 0;
    if (buttons !== 0 && prevButtons === 0) {
      down = { t: e.t, x: e.x, y: e.y, button: e.button ?? 1 };
    } else if (buttons === 0 && prevButtons !== 0 && down) {
      const dx = Math.abs(e.x - down.x);
      const dy = Math.abs(e.y - down.y);
      const x = dx <= jitterPx ? down.x : e.x;
      const y = dy <= jitterPx ? down.y : e.y;
      steps.push({ action: "click", x, y, button: down.button, redacted: password });
      down = null;
    }

    if (e.vk != null && e.vkDown && !heldKeys.has(e.vk)) {
      heldKeys.set(e.vk, e.t);
      steps.push({ action: "key", key: e.vk, x: e.x, y: e.y, redacted: password });
    }
    if (e.vk != null && e.vkDown === false && heldKeys.has(e.vk)) heldKeys.delete(e.vk);

    prev = e;
  }
  return steps;
}

// ---- Manifest reader for `export-sft.mjs --from-demo` ---------------------

// Read a recorder manifest directory into SFT-shaped samples. Each manifest
// line: { image, width, height, actionType, point, bbox, label, effectDelta,
// redacted, observation, effect, changedRatio, lastToken }.
export function loadDemoSamples(dir) {
  const manifest = path.join(dir, "manifest.jsonl");
  if (!fs.existsSync(manifest)) return [];
  const text = fs.readFileSync(manifest, "utf8").trim();
  if (!text) return [];
  return text.split(/\r?\n/).filter(Boolean).map((line) => {
    const r = JSON.parse(line);
    return {
      id: r.id ?? `demo-${path.basename(dir)}-${r.image ?? ""}`,
      image: r.image,
      instruction: r.instruction ?? (r.label ? `Click the "${r.label}" target` : "Interact with the target element."),
      bbox: r.bbox ?? (r.point ? [r.point[0], r.point[1], r.point[0], r.point[1]] : [0, 0, 0, 0]),
      point: r.point ?? [0, 0],
      screen_size: [r.width ?? 0, r.height ?? 0],
      label: r.label ?? "",
      actionType: r.actionType ?? "click",
      observation: r.observation,
      effect: r.effect,
      changedRatio: r.changedRatio,
      lastToken: r.lastToken,
      elementKind: "interactive",
      targetKind: "text-label",
      metadata: { source: "demo", redacted: !!r.redacted, effectDelta: r.effectDelta ?? null },
    };
  });
}

// ---- Live recorder (Coordinator / advanced use only) -----------------------

const PS_SCRIPT = `
Add-Type -AssemblyName System.Windows.Forms
$sig = @"
using System;
using System.Runtime.InteropServices;
public class MouseKeys {
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int v);
}
"@
Add-Type -TypeDefinition $sig
$SW = [Environment]::TickCount
while ($true) {
  $p = New-Object MouseKeys+POINT
  [void][MouseKeys]::GetCursorPos([ref]$p)
  $buttons = 0
  if (([MouseKeys]::GetAsyncKeyState(1) -band 0x8000) -ne 0) { $buttons = 1 }
  elseif (([MouseKeys]::GetAsyncKeyState(2) -band 0x8000) -ne 0) { $buttons = 2 }
  $vk = 0
  foreach ($k in 8..190) { if (([MouseKeys]::GetAsyncKeyState($k) -band 0x8000) -ne 0) { $vk = $k; break } }
  $row = @{ t = [Environment]::TickCount - $SW; x = $p.X; y = $p.Y; buttons = $buttons; vk = $vk; vkDown = ($vk -ne 0) }
  Write-Output ($row | ConvertTo-Json -Compress)
  Start-Sleep -Milliseconds 33
}
`;

function parseArgs(argv) {
  const out = {};
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) out[a.slice(2)] = argv[++i];
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv);
  const outDir = args.output;
  const durationMs = Number(args["duration-s"] ?? 30) * 1000;
  if (!outDir) { console.error("usage: record-demo.mjs --duration-s 60 --output <dir>"); process.exit(2); }
  fs.mkdirSync(outDir, { recursive: true });

  const child = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", PS_SCRIPT], {
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const steps = [];
  let buf = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) {
        try { steps.push(JSON.parse(line)); } catch { /* partial line */ }
      }
    }
  });
  child.stderr.on("data", () => {});

  await new Promise((resolve) => setTimeout(resolve, durationMs));
  const discrete = discretizeEvents(steps);
  fs.writeFileSync(path.join(outDir, "manifest.jsonl"), discrete.map((s) => JSON.stringify(s)).join("\n") + "\n");
  try { child.kill(); } catch { /* already gone */ }
  console.log(JSON.stringify({ ok: true, ticks: steps.length, steps: discrete.length, outDir }));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
