// Shared pure-GUI browser launcher for the 2048 and video benches. Isolated Edge instance is
// started by physically double-clicking a desktop .lnk (never an `open`/CDP URL op), the URL is
// typed into the address bar with physical SendInput, and only marker-matched PIDs are cleaned up.
// Pure helpers (parsers) are exported for offline unit tests; PS spawns use the full PowerShell path.
import { spawnSync } from "node:child_process";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { powershellPath } from "./helper.mjs";

const EDGE_EXE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";

function psSync(script) {
  const prefixed = `[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $OutputEncoding=[System.Text.Encoding]::UTF8; ${script}`;
  const r = spawnSync(powershellPath(), ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", prefixed],
    { encoding: "utf8", windowsHide: true });
  return { stdout: (r.stdout ?? "").trim(), stderr: (r.stderr ?? "").trim(), status: r.status };
}

// ---- .lnk on disk (WScript.Shell COM writes the file; it does NOT launch anything) ----------
export function createLnk(lnkPath, target, args, workdir) {
  const q = (s) => String(s).replace(/'/g, "''");
  const ps = [
    `$ws = New-Object -ComObject WScript.Shell`,
    `$sc = $ws.CreateShortcut('${q(lnkPath)}')`,
    `$sc.TargetPath = '${q(target)}'`,
    `$sc.Arguments = '${q(args)}'`,
    `if ('${q(workdir)}') { $sc.WorkingDirectory = '${q(workdir)}' }`,
    `$sc.Save()`,
  ].join(";");
  const r = psSync(ps);
  if (r.status !== 0) throw new Error(`createLnk failed: ${r.stderr}`);
  return lnkPath;
}

export function removeLnk(lnkPath) {
  try { fs.rmSync(lnkPath, { force: true }); } catch { /* ignore */ }
}

// ---- Progman / WorkerW desktop shell window (owned by explorer.exe) --------------------------
const WIN_ENUM_SIG = `
using System;using System.Runtime.InteropServices;using System.Text;
public class PsW {
 [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
 [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll", CharSet=CharSet.Auto)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
 [DllImport("user32.dll", CharSet=CharSet.Auto)] public static extern IntPtr FindWindowEx(IntPtr p, IntPtr c, string cls, string t);
 [DllImport("user32.dll", CharSet=CharSet.Auto)] public static extern IntPtr FindWindow(string cls, string t);
 public delegate bool EnumProc(IntPtr h, IntPtr l);
}`;
const PS_ADD_WIN_TYPE = `Add-Type -TypeDefinition '${WIN_ENUM_SIG.replace(/'/g, "''")}'`;

// Parse a Progman `ax` dump: each desktop icon is `<tabs><idx> list item <label>, Description: ...`.
export function parseProgmanAx(text) {
  const out = [];
  const re = /^\s*(\d+)\s+list item\s+([^,]+?)(?:\s*,\s*|\s*$)/gm;
  let m;
  while ((m = re.exec(String(text ?? ""))) !== null) {
    out.push({ index: Number(m[1]), label: m[2].trim() });
  }
  return out;
}

export function findProgman() {
  const ns = "[NullString]::Value";
  const script = [
    PS_ADD_WIN_TYPE,
    `$hits=@()`,
    `$prog=[PsW]::FindWindow('Progman',${ns})`,
    `$def=if($prog -ne [IntPtr]::Zero){ [PsW]::FindWindowEx($prog,[IntPtr]::Zero,'SHELLDLL_DefView',${ns}) } else { [IntPtr]::Zero }`,
    `if($def -ne [IntPtr]::Zero){ $p=0; [PsW]::GetWindowThreadProcessId($prog,[ref]$p)|Out-Null; $hits+=([PSCustomObject]@{hwnd=$prog.ToInt64();pid=$p}) }`,
    `else { $cb=[PsW+EnumProc]{ param($h,$l)`,
    `  $cls=New-Object System.Text.StringBuilder 256; [PsW]::GetClassName($h,$cls,256)|Out-Null`,
    `  if($cls.ToString() -eq 'WorkerW'){ $d=[PsW]::FindWindowEx($h,[IntPtr]::Zero,'SHELLDLL_DefView',${ns}); if($d -ne [IntPtr]::Zero){ $p=0; [PsW]::GetWindowThreadProcessId($h,[ref]$p)|Out-Null; $script:hits += [PSCustomObject]@{hwnd=$h.ToInt64();pid=$p} } }; return $true }`,
    `  [PsW]::EnumWindows($cb,[IntPtr]::Zero)|Out-Null }`,
    `$hits|ConvertTo-Json -Compress`,
  ].join("; ");
  const { stdout, stderr } = psSync(script);
  if (!stdout) { if (stderr) process.env.OSD_GUI_LAUNCH_DEBUG = stderr; return null; }
  try { const arr = JSON.parse(stdout); return Array.isArray(arr) ? arr[0] : arr; }
  catch { return null; }
}

// ---- Marker-matched browser PIDs and their top-level windows --------------------------------
export function browserPidsWithMarker(marker, procName = "msedge.exe") {
  const r = psSync(`Get-CimInstance Win32_Process -Filter "Name='${procName}'" | ` +
    `Where-Object { $_.CommandLine -like '*${marker}*' } | ForEach-Object { $_.ProcessId }`);
  return r.stdout.split(/\s+/).map(Number).filter((n) => n > 0);
}

// Walk up the parent process tree; return full chain + explorer-in-chain flag.
export function parentChain(pid, hops = 5) {
  const chain = [];
  let cur = Number(pid);
  for (let i = 0; i < hops && cur > 0; i++) {
    const r = psSync(`$p=Get-CimInstance Win32_Process -Filter "ProcessId=${cur}"; ` +
      `if($p){ $p | Select-Object ProcessId,Name,ParentProcessId | ConvertTo-Json -Compress }`);
    if (!r.stdout) break;
    let row;
    try { row = JSON.parse(r.stdout); } catch { break; }
    chain.push({ pid: row.ProcessId, name: row.Name, parentPid: row.ParentProcessId });
    cur = row.ParentProcessId;
  }
  const explorerInChain = chain.some((p) => p.name?.toLowerCase() === "explorer.exe");
  return { chain, explorerInChain, firstBrowserParentName: chain[1]?.name ?? null };
}

// List visible top-level HWNDs owned by the given PIDs (any class), returning {pid, window, title}.
export function listVisibleWindowsForPids(pids) {
  if (!pids?.length) return [];
  const pidSet = pids.join(",");
  const script = [
    PS_ADD_WIN_TYPE,
    `Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;using System.Text;public class T { [DllImport("user32.dll",CharSet=CharSet.Auto)] public static extern int GetWindowText(IntPtr h,StringBuilder s,int n); }'`,
    `$wanted=@(${pidSet})`,
    `$hits=@()`,
    `$cb=[PsW+EnumProc]{ param($h,$l)`,
    `  if(-not [PsW]::IsWindowVisible($h)){ return $true }`,
    `  $p=0; [PsW]::GetWindowThreadProcessId($h,[ref]$p)|Out-Null`,
    `  if($wanted -contains $p){ $sb=New-Object System.Text.StringBuilder 256; [T]::GetWindowText($h,$sb,256)|Out-Null; $script:hits += [PSCustomObject]@{pid=$p;window=$h.ToInt64();title=$sb.ToString()} }`,
    `  return $true }`,
    `[PsW]::EnumWindows($cb,[IntPtr]::Zero)|Out-Null`,
    `$hits|ConvertTo-Json -Compress`,
  ].join(";");
  const { stdout } = psSync(script);
  if (!stdout) return [];
  try { const arr = JSON.parse(stdout); return Array.isArray(arr) ? arr : [arr]; }
  catch { return []; }
}

// List visible top-level Chrome_WidgetWin_1 windows owned by the given PIDs: [{pid, window, title}].
export function listBrowserWindows(pids) {
  if (!pids.length) return [];
  const pidSet = pids.join(",");
  const script = [
    PS_ADD_WIN_TYPE,
    `$wanted=@(${pidSet})`,
    `$hits=@()`,
    `$cb=[PsW+EnumProc]{ param($h,$l)`,
    `  if(-not [PsW]::IsWindowVisible($h)){ return $true }`,
    `  $cls=New-Object System.Text.StringBuilder 256; [PsW]::GetClassName($h,$cls,256)|Out-Null`,
    `  if($cls.ToString() -ne 'Chrome_WidgetWin_1'){ return $true }`,
    `  $p=0; [PsW]::GetWindowThreadProcessId($h,[ref]$p)|Out-Null`,
    `  if($wanted -contains $p){ $script:hits += [PSCustomObject]@{pid=$p;window=$h.ToInt64()} }`,
    `  return $true }`,
    `[PsW]::EnumWindows($cb,[IntPtr]::Zero)|Out-Null`,
    `$hits|ConvertTo-Json -Compress`,
  ].join(";");
  const { stdout } = psSync(script);
  if (!stdout) return [];
  try { const arr = JSON.parse(stdout); return Array.isArray(arr) ? arr : [arr]; }
  catch { return []; }
}

// Snapshot existing Edge window HWNDs before the shortcut launch, so the new isolated instance
// can be distinguished from the user's personal browser.
export function snapshotEdgeWindows(procName = "msedge.exe") {
  const pids = browserPidsWithMarker("", procName);
  return listBrowserWindows(pids).map((w) => w.window);
}

export function findEdgeWindowByMarker(marker, exclude = []) {
  const pids = browserPidsWithMarker(marker);
  const wins = listBrowserWindows(pids).filter((w) => !exclude.includes(w.window));
  return wins[0] ?? null;
}

// Convert a screen physical point into frame image pixels (Rule B: image space maps by fr.window).
export function toImagePoint(fr, sx, sy) {
  const w = fr.window;
  const xs = fr.width / Math.max(1, w.width), ys = fr.height / Math.max(1, w.height);
  return [Math.round((sx - w.x) * xs), Math.round((sy - w.y) * ys)];
}

// Nearest SoM mark to an image-space point within `maxDist` px; null otherwise.
export function nearestMark(marks, imgX, imgY, maxDist = 25) {
  if (!Array.isArray(marks)) return null;
  let best = null, bestD = maxDist;
  for (const m of marks) {
    const c = m.center;
    if (!Array.isArray(c)) continue;
    const d = Math.hypot(c[0] - imgX, c[1] - imgY);
    if (d <= bestD) { bestD = d; best = m; }
  }
  return best;
}

// Kill only the browser PIDs this run spawned (matched by the temp user-data-dir marker).
export function cleanupBrowser(marker, procName = "msedge.exe") {
  const pids = browserPidsWithMarker(marker, procName);
  for (const pid of pids) {
    psSync(`Stop-Process -Id ${pid} -Force -ErrorAction SilentlyContinue`);
  }
  return pids;
}

// Physically double-click a desktop .lnk and wait for its isolated Edge window to appear.
// `label` matches the desktop icon text (.lnk extension stripped); `marker` tags the user-data-dir.
export async function launchBrowserByLnk(client, guard, { marker, label, edgeExe = EDGE_EXE,
  extraArgs = "", workdir = os.tmpdir() }) {
  const tmpDir = path.join(os.tmpdir(), marker);
  fs.mkdirSync(tmpDir, { recursive: true });
  const exclude = snapshotEdgeWindows();
  const lnkPath = path.join(os.homedir(), "Desktop", `${label}.lnk`);
  const args = `--user-data-dir="${tmpDir}" --no-first-run --no-default-browser-check --start-maximized ${extraArgs}`;
  createLnk(lnkPath, edgeExe, args, workdir);

  try {
    const progman = findProgman();
    if (!progman) throw new Error("desktop Progman shell window not found");
    const shell = { app: "explorer.exe", pid: progman.pid, window: progman.hwnd };
    const wantNorm = label.replace(/\.lnk$/i, "").toLowerCase();
    let entry = null;
    for (let i = 0; i < 24 && !entry; i++) {
      const ax = await client.call("ax", shell, { timeoutMs: 8000 });
      entry = parseProgmanAx(ax?.text ?? "").find((e) =>
        String(e.label).replace(/\.lnk$/i, "").trim().toLowerCase() === wantNorm);
      if (!entry) await new Promise((r) => setTimeout(r, 500));
    }
    if (!entry) throw new Error(`desktop icon "${label}" not found after refresh`);
    const el = await client.call("element", { ...shell, index: entry.index }, { timeoutMs: 5000 });
    const fr = await client.call("frame", { ...shell, max_width: 0, ocr: false,
      annotate: { som: true, rulers: false, max_marks: 120 } }, { timeoutMs: 8000 });
    const [imgX, imgY] = toImagePoint(fr, el.x, el.y);
    const mark = nearestMark(fr.marks, imgX, imgY);
    let dblClick = null, appeared = null;
    for (let attempt = 0; attempt < 2 && !appeared; attempt++) {
      guard.beginAction();
      try {
        dblClick = await client.call("click", { ...shell, target: [imgX, imgY], route: "physical",
          count: 2, verify: false, size: { width: fr.width, height: fr.height } }, { timeoutMs: 8000 });
      } finally { guard.endAction(); }
      for (let i = 0; i < 50 && !appeared; i++) {
        await new Promise((r) => setTimeout(r, 200));
        appeared = findEdgeWindowByMarker(marker, exclude);
      }
      if (appeared) {
        const ctx = { app: "msedge", pid: appeared.pid, window: appeared.window, lnkPath, tmpDir, marker,
          launchVia: dblClick?.via ?? null, doubleClickAttempts: attempt + 1,
          iconMarkId: mark?.id ?? null, iconImageTarget: [imgX, imgY] };
        const chain = parentChain(appeared.pid);
        ctx.parentChain = chain.chain;
        ctx.parentExplorerOk = chain.explorerInChain;
        ctx.firstBrowserParentName = chain.firstBrowserParentName;
        return ctx;
      }
    }
    throw new Error("isolated Edge window did not appear after 2 physical double-clicks");
  } catch (e) {
    removeLnk(lnkPath);
    try { cleanupBrowser(marker); } catch { /* best effort */ }
    throw e;
  }
}

// Type a URL into the address bar: physically mouse-click address bar (UIA/Screenshot grounded),
// Ctrl+A select all, unicode type URL, Enter. Never `open`/`open_app`/CDP.
export async function navigateAddressBar(client, ctx, url, { guard = null } = {}) {
  const fr = await client.call("frame", { ...ctx, max_width: 0, ocr: false,
    annotate: { som: true, rulers: false } }, { timeoutMs: 8000 });
  let sx = fr.window.x + Math.round(fr.window.width * 0.25);
  let sy = fr.window.y + Math.min(62, Math.round(fr.window.height * 0.06));
  let method = "visual-address-bar";
  try {
    await client.call("ax", ctx, { timeoutMs: 8000 });
    for (const t of ["地址和搜索", "Address and search"]) {
      const el = await client.call("element", { ...ctx, want: { text: t } }, { timeoutMs: 4000 }).catch(() => null);
      if (el?.x != null) { sx = el.x; sy = el.y; method = "uia-address-bar"; break; }
    }
  } catch { /* keep visual coordinate */ }
  const target = toImagePoint(fr, sx, sy);
  const size = { width: fr.width, height: fr.height };
  if (guard) guard.beginAction();
  let addressClickVia = null;
  try {
    const cr = await client.call("click", { ...ctx, target, route: "physical", size, verify: false }, { timeoutMs: 8000 });
    addressClickVia = cr?.via ?? null;
    await new Promise((r) => setTimeout(r, 200));
    await client.call("key", { ...ctx, key: "ctrl+a", route: "physical" }, { timeoutMs: 8000 });
    await new Promise((r) => setTimeout(r, 80));
    await client.call("type", { ...ctx, text: url, method: "unicode", route: "physical" }, { timeoutMs: 25000 });
    await client.call("key", { ...ctx, key: "enter", route: "physical" }, { timeoutMs: 8000 });
  } finally { if (guard) guard.endAction(); }
  return { focusedViaAddressBox: true, method, target, addressClickVia };
}

export { EDGE_EXE, psSync };
