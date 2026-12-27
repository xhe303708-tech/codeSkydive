// Windows side of the service (docs/windows-executor.md): config in %APPDATA%\codeSkydive, state in
// %LOCALAPPDATA%\codeSkydive, the helper `codeskydive-native.exe` on the named pipe
// \\.\pipe\codeskydive-native-<user name>. Built on path.win32 with its host calls injectable, so
// the unit tests on a Mac exercise the same logic as a Windows run.
import { execFile, execFileSync, spawn as nodeSpawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { win32 as path } from "node:path";
import { configPathWithLegacy, stateDirWithLegacy } from "./brand-paths.js";
import { withEnvAliases } from "../env-compat.js";
import { awaitFile } from "./awaitfile.js";
import { findStartApp } from "./win32-apps.js";
import { windowsDesktopApps } from "./win32-desktop.js";

export const HELPER = "codeskydive-native.exe";

export function win32Platform({ env = process.env, home = homedir(), user = safeUser(), spawn = nodeSpawn, run = execFile, runSync = execFileSync, fsDeps, desktop = windowsDesktopApps({ env, home }) } = {}) {
  const local = env.LOCALAPPDATA || path.join(home, "AppData", "Local");
  const roaming = env.APPDATA || path.join(home, "AppData", "Roaming");
  const stateDir = () => stateDirWithLegacy(path.join(local, "codeSkydive"), path.join(local, "OpenSkydive"), fsDeps);
  const starts = new Map(); // pid -> start time; a pid's start never changes while it lives

  // A codeskydive:// link for the Windows app (app-win, ShellApp.HandleProtocol): its registered
  // handler is started with the link, so a running app gets it through its single-instance bridge
  // and an app that is not running starts and handles it, as `open -b` does on macOS.
  const openAppLink = (link) => new Promise((ok, fail) => {
    const exe = appHandler(runSync);
    if (!exe) { fail(new Error("the codeSkydive app for Windows is not installed (no codeskydive:// handler): start codeSkydive.exe once")); return; }
    let child;
    try { child = spawn(exe, [link], { detached: true, windowsHide: true, stdio: "ignore", env: withSystemPath(env) }); } catch (e) { fail(new Error(`could not reach the codeSkydive app: ${e.message}`)); return; }
    child.once("error", (e) => fail(new Error(`could not reach the codeSkydive app: ${e.message}`)));
    child.once("spawn", () => { child.unref(); ok(); });
  });

  return {
    name: "win32",
    configFile: (e = env) => { const al = withEnvAliases(e); return configPathWithLegacy(path.join(roaming, "codeSkydive", "config.json"), path.join(roaming, "OpenSkydive", "config.json"), al.CODESKYDIVE_CONFIG, fsDeps); },
    stateDir,
    statePath: () => path.join(stateDir(), "state.db"),
    tokensPath: () => path.join(stateDir(), "tokens.json"), // legacy JSON, imported once into state.db
    defaultSocket: () => `\\\\.\\pipe\\codeskydive-native-${user}`,
    approvalsPath: () => path.join(stateDir(), "approvals.json"),
    heldSeparator: ";",
    helperName: HELPER,

    // executor.nativeApp / CODESKYDIVE_NATIVE_APP alone when given; else the per-user install, the
    // state-dir deploy, and the repository build last: on a workstation whose checkout folder is
    // sandbox-marked, Windows lowers the integrity of executables launched from inside the repo,
    // whereas the installed copy outside it runs at the interactive session's integrity level.
    helperCandidates(explicit, serviceRoot) {
      if (explicit) return [explicit];
      return [
        path.join(local, "Programs", "codeSkydive", HELPER),
        path.join(local, "codeSkydive", "native", HELPER),
        path.join(serviceRoot, "native-win", "target", "release", HELPER),
        path.join(local, "Programs", "OpenSkydive", "openskydive-native.exe"),
        path.join(local, "OpenSkydive", "native", "openskydive-native.exe"),
        path.join(serviceRoot, "native-win", "target", "release", "openskydive-native.exe"),
      ];
    },

    // Detached, hidden and unref'd: the helper outlives the service and never shows a console.
    // A non-default pipe reaches the helper as CODESKYDIVE_NATIVE_SOCK.
    launchHelper(exe, { socket } = {}) {
      return new Promise((ok, fail) => {
        const extra = socket && socket !== `\\\\.\\pipe\\codeskydive-native-${user}` ? { CODESKYDIVE_NATIVE_SOCK: socket, OPENSKYDIVE_NATIVE_SOCK: socket } : {};
        let child;
        try {
          child = spawn(exe, [], { detached: true, windowsHide: true, stdio: "ignore", env: withSystemPath({ ...withEnvAliases(env), ...extra }) });
        } catch (e) { fail(new Error(`could not launch ${exe}: ${e.message}`)); return; }
        child.once("error", (e) => fail(new Error(`could not launch ${exe}: ${e.message}`)));
        child.once("spawn", () => { child.unref(); ok(); });
      });
    },

    // Probing a named pipe with fs opens an instance of it: let the client dial instead.
    socketPresent: null,

    // The helper launches an app that is not running and restores a minimized window itself,
    // without activating it, so there is nothing to do before asking it again.
    reopenApp: async () => {},

    // front: shell activation, which brings the app forward. Background: the helper launches the
    // app without activating it on the first observe or act that names it. URLs/files/AUMIDs go
    // through explorer.exe (the association handler) with an args array — no shell string injection.
    // Exact exe paths are spawned detached directly. The native helper's `open` op (ShellExecuteExW)
    // is the preferred route on the executor layer; this is the safe platform fallback.
    async openApp(app, { front = false, file = null, url = null, exists } = {}) {
      const a = String(app);
      const resolved = url || (file ? expandWinPath(file, home) : null);
      if (resolved && !url) await awaitFile(resolved, exists && { exists }).catch((e) => { throw new Error(`open ${app}: ${e.message}`); });
      const winDir = env.SystemRoot || env.SYSTEMROOT || "C:\\Windows";
      const explorer = path.join(winDir, "explorer.exe");
      const existsFile = fsDeps?.existsSync ?? ((p) => { try { return existsSync(p); } catch { return false; } });
      // Desktop shortcuts are launched through the shell with their .lnk/.url file. The shell resolves
      // the target and arguments exactly as a double-click would; the name is kept for the app lookup
      // that follows, since a shortcut file is not an executable path.
      const directShortcut = /\.(?:lnk|url|appref-ms)$/i.test(a) ? expandWinPath(a, home) : null;
      const desktopHit = !directShortcut && !url && !file && !/^[A-Za-z]:[\\/]|^\\\\/.test(a) && !a.includes("!") ? desktop?.(a) : null;
      const shortcut = directShortcut ?? desktopHit?.path ?? null;
      const shortcutName = desktopHit?.label ?? (shortcut ? path.basename(shortcut).replace(/\.(?:lnk|url|appref-ms)$/i, "") : null);
      if (!front && !file && !url && !shortcut) return;
      if (shortcut) {
        await awaitFile(shortcut, exists && { exists }).catch((e) => { throw new Error(`open ${app}: ${e.message}`); });
        return new Promise((ok, fail) => {
          let child;
          try { child = spawn(explorer, [shortcut], { detached: true, windowsHide: true, stdio: "ignore", env: withSystemPath(env) }); }
          catch (e) { fail(new Error(`open ${app}: ${e.message}`)); return; }
          child.once("error", (e) => fail(new Error(`open ${app}: ${e.message}`)));
          child.once("spawn", () => { child.unref(); ok(shortcutName || app); });
        });
      }
      const exeTarget = resolveExeTarget(a, { winDir, env, existsFile });
      const isAumid = a.includes("!");
      const appIsExe = /\.exe$/i.test(a) || /^[A-Za-z]:[\\/]/.test(a);
      // Always pass a PATH containing System32 + Windows: a host launched with a stripped PATH made
      // spawn("explorer.exe") / spawn("msedge") fail with ENOENT in ~10 ms.
      const [cmd, args] = isAumid ? [explorer, [`shell:AppsFolder\\${a}`, ...(resolved ? [resolved] : [])]]
        : resolved ? (appIsExe ? [exeTarget, [resolved]] : [explorer, [resolved]])
        : [exeTarget, []];
      return new Promise((ok, fail) => {
        let child;
        try { child = spawn(cmd, args, { detached: true, windowsHide: true, stdio: "ignore", env: withSystemPath(env) }); }
        catch (e) { fail(new Error(`open ${app}: ${e.message}`)); return; }
        child.once("error", (e) => fail(new Error(`open ${app}: ${e.message}`)));
        child.once("spawn", () => { child.unref(); ok(); });
      });
    },

    openSettings: () => openAppLink("codeskydive://settings").catch((e) => { throw new Error(`could not open codeSkydive Settings: ${e.message}`); }),
    openAppLink,

    // Pid listening on a TCP port, from `netstat -ano -p TCP` (a listening row has a 0 port remote).
    // Best-effort: no netstat/row means "unknown owner", not a success.
    listener(port) {
      try { return parseNetstat(runSync("netstat", ["-ano", "-p", "TCP"], { windowsHide: true }).toString(), port); } catch { return null; }
    },

    // Start time in UTC, read once per pid with PowerShell (about a third of a second) and cached.
    // Best-effort metadata: a read failure leaves v = null, never a reported success.
    processStart(pid) {
      if (starts.has(pid)) return starts.get(pid);
      let v = null;
      try {
        v = decodePsOut(runSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command",
          `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; (Get-Process -Id ${Number(pid)} -ErrorAction Stop).StartTime.ToUniversalTime().ToString('o')`], { windowsHide: true, timeout: 10000 })).trim() || null;
      } catch { /* best-effort cleanup, intentionally ignored */ }
      if (v) starts.set(pid, v);
      return v;
    },

    appId: windowsAppId,
    findApp: findStartApp, // a name the helper cannot launch -> its Start menu AUMID or .exe path
    appIdUsage: "<image name | path\\to\\app.exe | AUMID>",
    // Windows has no accessibility grant; whether the helper reaches the desktop is its health reply.
    axTrusted: async () => null,
    chatgpt: false,
    draw: true, // pen-win.js: SendInput in the foreground, the one place that takes it
    // codeSkydive.exe hosts the service (ServiceSupervisor) and starts it again on codeskydive://restart.
    // A signal here would be a hard kill, with no executor reset and no one to start the service again.
    restartHost: "codeSkydive.exe",
    // codeskydive queue --app: nothing to do up front; the helper launches the app without
    // activating it on the first observe or act that names it. false says so.
    startInBackground: () => false,
    stopService: (_pid, port) => openAppLink(`codeskydive://restart?port=${port}`),
    probeApp: "explorer.exe",
  };
}

// Decode PowerShell stdout as UTF-8; GBK (OEM 936) fallback on replacement characters.
// Launch env that always includes System32 and Windows so child processes can spawn system tools.
function withSystemPath(env) {
  const root = env.SystemRoot || env.SYSTEMROOT || "C:\\Windows";
  const add = [path.join(root, "System32"), root];
  const key = Object.keys(env).find((k) => k.toLowerCase() === "path") || "Path";
  const cur = String(env[key] ?? "").split(path.delimiter).filter(Boolean);
  const have = new Set(cur.map((s) => s.toLowerCase()));
  const missing = add.filter((d) => !have.has(d.toLowerCase()));
  return { ...env, [key]: [...missing, ...cur].join(path.delimiter) };
}

// Bare image names (msedge.exe, chrome, notepad) are not in PATH on Windows: resolve known install
// locations to an absolute exe so CreateProcess never fails with ENOENT. Complex names fall back to
// the caller's text unchanged.
function resolveExeTarget(a, { winDir, env, existsFile }) {
  if (a.includes(":") || a.includes("/") || a.includes("\\") || !/^[A-Za-z0-9_.-]+$/.test(a)) return a;
  const name = (/\.exe$/i.test(a) ? a : `${a}.exe`).toLowerCase();
  const pf = env.ProgramFiles || "C:\\Program Files";
  const pf86 = env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
  const stem = name.replace(/\.exe$/, "");
  const candidates = name === "msedge.exe" ? [path.join(pf86, "Microsoft", "Edge", "Application", name), path.join(pf, "Microsoft", "Edge", "Application", name)]
    : name === "chrome.exe" ? [path.join(pf, "Google", "Chrome", "Application", name), path.join(pf86, "Google", "Chrome", "Application", name)]
    : name === "firefox.exe" ? [path.join(pf, "Mozilla Firefox", name), path.join(pf86, "Mozilla Firefox", name)]
    : [path.join(pf, stem, name), path.join(pf86, stem, name)];
  candidates.push(path.join(winDir, "System32", name), path.join(winDir, name));
  return candidates.find((p) => existsFile(p)) || a;
}

function decodePsOut(out) {
  const buf = Buffer.isBuffer(out) ? out : Buffer.from(String(out), "utf8");
  const utf8 = new TextDecoder("utf-8").decode(buf);
  if (utf8.includes("\uFFFD")) {
    try { return new TextDecoder("gbk").decode(buf); } catch { return utf8; }
  }
  return utf8;
}

function expandWinPath(file, home) {
  const f = String(file).trim();
  if (f === "~") return home;
  if (f.startsWith("~/") || f.startsWith("~\\")) return path.join(home, f.slice(2));
  return f;
}

// The app's path from its per-user protocol registration (ProtocolRegistrar.cs): `"C:\...\codeSkydive.exe" "%1"`.
export function appHandler(runSync = execFileSync) {
  for (const scheme of ["codeskydive", "openskydive"]) {
    try {
      const out = decodePsOut(runSync("reg", ["query", `HKCU\\Software\\Classes\\${scheme}\\shell\\open\\command`, "/ve"], { windowsHide: true, timeout: 10000 }));
      const hit = /REG_SZ\s+"([^"]+\.exe)"/i.exec(out)?.[1];
      if (hit) return hit;
    } catch { /* try the legacy scheme key next */ }
  }
  return null;
}

function safeUser() { try { return userInfo().username; } catch { return process.env.USERNAME || "user"; } }

export function parseNetstat(text, port) {
  for (const line of String(text).split(/\r?\n/)) {
    const f = line.trim().split(/\s+/);
    if (f[0] !== "TCP" || f.length < 5) continue;
    if (f[1].endsWith(`:${port}`) && /:0$/.test(f[2])) return Number(f.at(-1)) || null;
  }
  return null;
}

// The approvals key of a Windows app: an AppUserModelID as given, else the lower-case image name
// with `.exe` (`notepad`, `C:\Windows\notepad.exe` and `Notepad.EXE` all give `notepad.exe`).
export function windowsAppId(arg) {
  const a = String(arg).trim();
  if (a.includes("!")) {
    if (!/^[\w.-]+![\w.-]+$/.test(a)) throw new Error(`"${arg}" is not an AppUserModelID`);
    return a;
  }
  const base = a.split(/[\\/]/).filter(Boolean).at(-1) ?? "";
  if (!/^[\w .()-]+$/.test(base)) throw new Error(`"${arg}" is neither an image name, an .exe path nor an AppUserModelID`);
  const lower = base.toLowerCase();
  return lower.endsWith(".exe") ? lower : `${lower}.exe`;
}

export const win32 = win32Platform();
