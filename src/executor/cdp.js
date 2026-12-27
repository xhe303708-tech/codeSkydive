// Chromium DevTools Protocol (CDP) background input route for non-high-risk Electron apps on
// Windows (docs/windows-executor.md, docs/windows-input-spike.md). Drives the DOM purely in the
// background (`Input.dispatchMouseEvent`, `Input.insertText`, `Input.dispatchKeyEvent`;
// `Runtime.evaluate` read-only for DPR). Never drives high-risk apps (browsers, terminals,
// password managers) and never restarts a running app without user consent. Browsers are allowed by default (issue #65).
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { HIGH_RISK } from "./approvals.js";
import { CdpSocket, httpJson } from "./cdp-ws.js";

const EXTRA_BLOCKED = new Set(["termius.exe"]);
const MOD_BITS = { alt: 1, opt: 1, option: 1, ctrl: 2, control: 2, super: 2, cmd: 2, command: 2, primary: 2, meta: 4, win: 4, windows: 4, shift: 8 };
// Windows user-data dirs for DevToolsActivePort lookup (zero-PowerShell port discovery for Chromium browsers).
const WIN_BROWSER_DIRS = {
  "chrome.exe": "Google\\Chrome\\User Data",
  "msedge.exe": "Microsoft\\Edge\\User Data",
  "brave.exe": "BraveSoftware\\Brave-Browser\\User Data",
  "vivaldi.exe": "Vivaldi\\Application\\..\\User Data",
  "chromium.exe": "Chromium\\User Data",
};
const BROWSER_ENV_KEY = { "chrome.exe": "chrome", "msedge.exe": "edge", "brave.exe": "brave", "vivaldi.exe": "vivaldi", "chromium.exe": "chromium" };
// Process/command-line discovery spawns PowerShell (hundreds of ms); only Chromium browsers can
// expose a remote-debugging port this way, and it never blocks an input call.
const PROBE_IMAGES = new Set([...Object.keys(WIN_BROWSER_DIRS), "opera.exe", "arc.exe"]);
const POSITIVE_TTL_MS = 30000;
const NEGATIVE_TTL_MS = 120000;

export function devToolsActivePortFromFile(img, { env = process.env, platform = process.platform, read = (f) => readFileSync(f, "utf8") } = {}) {
  if (platform !== "win32" || !env.LOCALAPPDATA) return null;
  const sub = WIN_BROWSER_DIRS[img];
  if (!sub) return null;
  try {
    const [p] = String(read(join(env.LOCALAPPDATA, sub, "DevToolsActivePort")) || "").split(/\r?\n/);
    const n = Number(p);
    return n > 0 && n < 65536 ? n : null;
  } catch { return null; }
}

function browserEnvPort(img, raw) {
  const id = BROWSER_ENV_KEY[img];
  if (!id) return null;
  for (const part of String(raw || "").split(",")) {
    const [k, v] = part.split("=").map((s) => s?.trim());
    if (k === id && Number(v) > 0 && Number(v) < 65536) return Number(v);
  }
  return null;
}

const NAMED_KEYS = {
  return: ["Enter", "Enter", 13, "\r"], enter: ["Enter", "Enter", 13, "\r"],
  escape: ["Escape", "Escape", 27], esc: ["Escape", "Escape", 27],
  tab: ["Tab", "Tab", 9, "\t"], backspace: ["Backspace", "Backspace", 8], back_space: ["Backspace", "Backspace", 8],
  space: [" ", "Space", 32, " "], delete: ["Delete", "Delete", 46], del: ["Delete", "Delete", 46],
  insert: ["Insert", "Insert", 45], home: ["Home", "Home", 36], end: ["End", "End", 35],
  page_up: ["PageUp", "PageUp", 33], pageup: ["PageUp", "PageUp", 33],
  page_down: ["PageDown", "PageDown", 34], pagedown: ["PageDown", "PageDown", 34],
  left: ["ArrowLeft", "ArrowLeft", 37], arrowleft: ["ArrowLeft", "ArrowLeft", 37], arrow_left: ["ArrowLeft", "ArrowLeft", 37],
  up: ["ArrowUp", "ArrowUp", 38], arrowup: ["ArrowUp", "ArrowUp", 38], arrow_up: ["ArrowUp", "ArrowUp", 38],
  right: ["ArrowRight", "ArrowRight", 39], arrowright: ["ArrowRight", "ArrowRight", 39], arrow_right: ["ArrowRight", "ArrowRight", 39],
  down: ["ArrowDown", "ArrowDown", 40], arrowdown: ["ArrowDown", "ArrowDown", 40], arrow_down: ["ArrowDown", "ArrowDown", 40],
};

export function imageKey(app) {
  const s = String(app || "").trim().toLowerCase().split(/[\\/]/).pop();
  return s.endsWith(".exe") ? s : `${s}.exe`;
}

export function isHighRiskApp(app) {
  const raw = String(app || "").trim().toLowerCase();
  const img = imageKey(app);
  return HIGH_RISK.has(raw) || HIGH_RISK.has(img) || EXTRA_BLOCKED.has(img);
}

export function parseEnvPorts(raw = process.env.CODESKYDIVE_CDP_PORTS || "") {
  const map = new Map();
  if (!raw.trim()) return map;
  if (raw.trim().startsWith("{")) {
    try {
      for (const [k, v] of Object.entries(JSON.parse(raw))) {
        if (Number(v) > 0) map.set(imageKey(k), Number(v));
      }
      return map;
    } catch { return map; }
  }
  for (const part of raw.split(",")) {
    const [k, v] = part.split("=").map((s) => s?.trim());
    if (k && Number(v) > 0) map.set(imageKey(k), Number(v));
  }
  return map;
}

export function parseKeySpec(spec) {
  const parts = String(spec || "").trim().split("+").map((p) => p.trim()).filter(Boolean);
  if (!parts.length) throw new Error("invalid-args: empty key spec");
  const last = parts.pop();
  let modifiers = 0;
  for (const m of parts) modifiers |= MOD_BITS[m.toLowerCase()] ?? 0;
  const low = last.toLowerCase().replace(/-/g, "_"); // arrow-left / page-down normalize to arrow_left / page_down
  if (NAMED_KEYS[low]) {
    const [key, code, vk, text] = NAMED_KEYS[low];
    return { key, code, vk, text, modifiers };
  }
  if (/^f([1-9]|1\d|2[0-4])$/i.test(low)) {
    const n = Number(low.slice(1));
    return { key: `F${n}`, code: `F${n}`, vk: 111 + n, modifiers };
  }
  if (last.length === 1) {
    const upper = last.toUpperCase();
    const isLetter = upper >= "A" && upper <= "Z";
    const isDigit = upper >= "0" && upper <= "9";
    const vk = isLetter || isDigit ? upper.charCodeAt(0) : last.charCodeAt(0);
    const code = isLetter ? `Key${upper}` : isDigit ? `Digit${upper}` : "";
    return { key: last, code, vk, text: modifiers === 0 ? last : undefined, modifiers };
  }
  throw new Error(`invalid-args: unknown key: ${last}`);
}

// Fallback CDP port lookup: process/command-line scan, gated to win32 in the constructor below.
// Best-effort: returns null when PowerShell/Win32_Process is unavailable, never a reported hit.
function queryWin32Port(img) {
  return new Promise((resolve) => {
    const ps = `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$p = Get-CimInstance Win32_Process -Filter "Name='${img.replace(/'/g, "")}'" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -match '--remote-debugging-port=(\\d+)' } | Select-Object -First 1; if ($p -and $p.CommandLine -match '--remote-debugging-port=(\\d+)') { $Matches[1] }`;
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", ps], { windowsHide: true, timeout: 3000 }, (e, out) => {
      const n = Number(String(out || "").trim());
      resolve(!e && n > 0 && n < 65536 ? n : null);
    });
  });
}

export class CdpBridge {
  constructor(log = () => {}, deps = {}) {
    this.log = log;
    this.httpJson = deps.httpJson ?? httpJson;
    this.createSocket = deps.createSocket ?? ((url) => new CdpSocket(url));
    this.probePort = deps.probePort ?? (process.platform === "win32" ? queryWin32Port : async () => null);
    this.envPorts = deps.ports ? new Map(Object.entries(deps.ports).map(([k, v]) => [imageKey(k), Number(v)])) : null;
    this.cache = new Map(); // imageKey -> { port, at } (30s positive / 120s negative TTL)
    this.probing = new Map(); // imageKey -> background WMI probe in flight (never awaited by input)
    this.sockets = new Map(); // port -> { ws, dpr, at, chromeLeft, chromeTop, vw, vh }
  }

  async resolvePort(app) {
    if (isHighRiskApp(app)) return null;
    const img = imageKey(app);
    const configured = (this.envPorts ?? parseEnvPorts()).get(img);
    if (configured) return configured;
    const fromBrowserEnv = browserEnvPort(img, process.env.CODESKYDIVE_BROWSER_CDP || "");
    if (fromBrowserEnv) return fromBrowserEnv;

    const hit = this.cache.get(img);
    const ttl = hit?.port ? POSITIVE_TTL_MS : NEGATIVE_TTL_MS;
    if (hit && Date.now() - hit.at < ttl) return hit.port;

    let port = devToolsActivePortFromFile(img);
    if (port) {
      try { await this.httpJson(`http://127.0.0.1:${port}/json/version`, 600); }
      catch { port = null; }
    }
    this.cache.set(img, { port, at: Date.now() });
    // The PowerShell/WMI fallback runs once in the background and only enriches the NEXT action;
    // waiting for it here added hundreds of ms to the first click after every negative TTL.
    if (!port && this.probePort && PROBE_IMAGES.has(img) && !this.probing.has(img)) {
      const pending = Promise.resolve().then(() => this.probePort(img))
        .then((n) => { const found = Number(n) > 0 && Number(n) < 65536 ? Number(n) : null; this.cache.set(img, { port: found, at: Date.now() }); return found; })
        .catch(() => null)
        .finally(() => { this.probing.delete(img); });
      this.probing.set(img, pending);
    }
    return port;
  }

  async session(port) {
    const cur = this.sockets.get(port);
    // Refresh the page target every 30s so tabs switched by the user are never driven on a stale tab socket.
    if (cur?.ws.connected && Date.now() - cur.at < 30000) return cur;
    if (cur?.ws) { try { cur.ws.close(); } catch { } }
    const list = await this.httpJson(`http://127.0.0.1:${port}/json/list`, 1500);
    const pages = (Array.isArray(list) ? list : []).filter((t) => t?.type === "page" && t.webSocketDebuggerUrl).slice(0, 6);
    if (!pages.length) throw new Error(`CDP port ${port} has no page target`);
    let lastErr = null;
    for (const page of pages) {
      const ws = this.createSocket(page.webSocketDebuggerUrl);
      try {
        await ws.connect();
        let dpr = 1, chromeLeft = 0, chromeTop = 0, vw = 0, vh = 0;
        try {
          const r = await ws.send("Runtime.evaluate", { expression: "window.devicePixelRatio || 1", returnByValue: true }, 2000);
          if (Number(r?.result?.value) > 0) dpr = Number(r.result.value);
        } catch { /* default 1 */ }
        try {
          const expr = "(() => { const b = window.outerWidth - window.innerWidth; const l = Math.max(0, b / 2); const t = Math.max(0, window.outerHeight - window.innerHeight - l); return { left: l, top: t, width: window.innerWidth, height: window.innerHeight, visible: document.visibilityState !== 'hidden' }; })()";
          const r = await ws.send("Runtime.evaluate", { expression: expr, returnByValue: true }, 2000);
          const v = r?.result?.value;
          if (v && typeof v === "object") {
            if (v.visible === false) { lastErr = new Error("page target is hidden"); try { ws.close(); } catch { } continue; }
            chromeLeft = Math.max(0, Number(v.left) || 0);
            chromeTop = Math.max(0, Number(v.top) || 0);
            vw = Number(v.width) || 0;
            vh = Number(v.height) || 0;
          }
        } catch { /* fall back to window-relative coordinates */ }
        const s = { ws, dpr, at: Date.now(), chromeLeft, chromeTop, vw, vh };
        this.sockets.set(port, s);
        return s;
      } catch (e) { lastErr = e; try { ws.close(); } catch { } }
    }
    throw lastErr ?? new Error(`CDP port ${port} has no visible page target`);
  }

  // Try to execute a single input op over loopback CDP. Returns { ok: true, via: "cdp" } or null
  // when CDP is unavailable or inapplicable (caller falls through to the native helper).
  async tryOp(op, args, { scale } = {}) {
    if (isHighRiskApp(args.app)) return null;
    if ((op === "click" || op === "scroll") && !Array.isArray(args.target)) return null;
    const port = await this.resolvePort(args.app);
    if (!port) return null;
    try {
      const { ws, dpr, chromeLeft, chromeTop, vw, vh } = await this.session(port);
      if (!(await this.pageVisible(ws))) throw new Error("page target is hidden");
      const ratio = scale || dpr || 1;
      // args.target is window-frame-relative (in capture px); subtract window chrome so it lands on page CSS px.
      const pt = (p) => [Math.round(p[0] / ratio - (chromeLeft || 0)), Math.round(p[1] / ratio - (chromeTop || 0))];
      const inViewport = (p) => { const [x, y] = pt(p); return vw <= 0 || vh <= 0 || (x >= 0 && y >= 0 && x <= vw && y <= vh); };
      if ((op === "click" || op === "scroll") && !inViewport(args.target)) return null;
      if (op === "drag" && (!inViewport(args.from) || !inViewport(args.to))) return null;
      if (op === "click") {
        const [x, y] = pt(args.target);
        const button = args.button || "left";
        const count = Math.max(1, Math.min(3, args.count || 1));
        const modifiers = (args.modifiers || []).reduce((a, m) => a | (MOD_BITS[String(m).toLowerCase()] ?? 0), 0);
        await ws.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, modifiers });
        for (let i = 1; i <= count; i++) {
          await ws.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button, clickCount: i, modifiers });
          await ws.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button, clickCount: i, modifiers });
        }
      } else if (op === "drag") {
        const [fx, fy] = pt(args.from);
        const [tx, ty] = pt(args.to);
        const modifiers = (args.modifiers || []).reduce((a, m) => a | (MOD_BITS[String(m).toLowerCase()] ?? 0), 0);
        await ws.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: fx, y: fy, modifiers });
        await ws.send("Input.dispatchMouseEvent", { type: "mousePressed", x: fx, y: fy, button: "left", clickCount: 1, modifiers });
        for (let i = 1; i <= 8; i++) {
          await ws.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: Math.round(fx + (tx - fx) * i / 8), y: Math.round(fy + (ty - fy) * i / 8), button: "left", modifiers });
        }
        await ws.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: tx, y: ty, button: "left", clickCount: 1, modifiers });
      } else if (op === "scroll") {
        const [x, y] = pt(args.target);
        const step = Math.round(Math.abs(args.pages ?? 1) * 5 * 120);
        const d = args.direction || "down";
        const deltaX = d === "right" ? step : d === "left" ? -step : 0;
        const deltaY = d === "down" ? step : d === "up" ? -step : 0;
        await ws.send("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX, deltaY });
      } else if (op === "type") {
        for (const chunk of String(args.text || "").split(/(\n|\t)/)) {
          if (chunk === "\n") await this.sendKey(ws, parseKeySpec("Return"));
          else if (chunk === "\t") await this.sendKey(ws, parseKeySpec("Tab"));
          else if (chunk) await ws.send("Input.insertText", { text: chunk });
        }
      } else if (op === "key") {
        await this.sendKey(ws, parseKeySpec(args.key));
      } else {
        return null;
      }
      return { ok: true, via: "cdp" };
    } catch (e) {
      this.log(`cdp: ${args.app} ${op} fell back (${e.message})`);
      const s = this.sockets.get(port);
      if (s?.ws) { try { s.ws.close(); } catch { } }
      this.sockets.delete(port);
      return null;
    }
  }

  async sendKey(ws, k) {
    const base = { key: k.key, code: k.code || undefined, windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk, modifiers: k.modifiers };
    await ws.send("Input.dispatchKeyEvent", { type: k.text ? "keyDown" : "rawKeyDown", ...base, ...(k.text && { text: k.text, unmodifiedText: k.text }) });
    await ws.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
  }

  // A hidden tab still accepts Input.* events but nothing appears on screen; fall back to native
  // input instead of reporting a click that the user cannot see.
  async pageVisible(ws) {
    try {
      const r = await ws.send("Runtime.evaluate", { expression: "document.visibilityState !== 'hidden'", returnByValue: true }, 800);
      return r?.result?.value !== false;
    } catch { return false; }
  }

  close() {
    for (const s of this.sockets.values()) s.ws.close();
    this.sockets.clear();
  }
}
