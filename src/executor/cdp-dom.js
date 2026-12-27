// Opportunistic CDP (Chromium DevTools Protocol) browser channel. A best-effort DOM/input route:
// returns null when no debuggable page is reachable within the budget, never throws, and never
// launches or restarts the user's browser. Physical input remains the universal fallback.
// Reuses the loopback WS/HTTP helpers and port parsing from cdp.js / cdp-ws.js.
import { httpJson, CdpSocket } from "./cdp-ws.js";
import { imageKey, parseEnvPorts, parseKeySpec } from "./cdp.js";

const SESSION_TTL_MS = 1000;
const OVERALL_TIMEOUT_MS = 300;
const sessions = new Map(); // port -> { ws, dpr, at }

async function findPort(app, opts = {}) {
  if (opts.port != null) return Number(opts.port);
  return parseEnvPorts().get(imageKey(app)) ?? null;
}

async function openSession(port) {
  const hit = sessions.get(port);
  if (hit && Date.now() - hit.at < SESSION_TTL_MS && hit.ws.connected) return hit;
  const list = await httpJson(`http://127.0.0.1:${port}/json/list`, 1500);
  const page = Array.isArray(list) && (list.find((t) => t.type === "page" && t.webSocketDebuggerUrl) || list.find((t) => t.webSocketDebuggerUrl));
  if (!page?.webSocketDebuggerUrl) throw new Error("no page target");
  const ws = new CdpSocket(page.webSocketDebuggerUrl);
  await ws.connect(1500);
  let dpr = 1;
  try {
    const r = await ws.send("Runtime.evaluate", { expression: "window.devicePixelRatio || 1", returnByValue: true }, 1500);
    if (Number(r?.result?.value) > 0) dpr = Number(r.result.value);
  } catch { /* keep 1 */ }
  const s = { ws, dpr, at: Date.now() };
  sessions.set(port, s);
  return s;
}

async function clickAt(ws, x, y, button = "left") {
  await ws.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button });
  await ws.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button, clickCount: 1 });
  await ws.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button, clickCount: 1 });
}

// Resolves a CSS selector to its live centre in viewport CSS pixels via Runtime.evaluate.
async function resolveRefPoint(ws, ref) {
  const expr = `(() => { const el = document.querySelector(${JSON.stringify(String(ref))}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`;
  const r = await ws.send("Runtime.evaluate", { expression: expr, returnByValue: true }, 1500);
  const v = r?.result?.value;
  if (!v || !v.w || !v.h) return null;
  return [v.x + v.w / 2, v.y + v.h / 2];
}

async function sendKey(ws, k) {
  const base = { key: k.key, code: k.code || undefined, windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk, modifiers: k.modifiers };
  await ws.send("Input.dispatchKeyEvent", { type: k.text ? "keyDown" : "rawKeyDown", ...base, ...(k.text && { text: k.text, unmodifiedText: k.text }) });
  await ws.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
}

async function runAction(app, action, opts = {}) {
  const kind = action?.kind;
  if (!kind) return null;
  const port = await findPort(app, opts);
  if (!port) return null;
  const { ws } = await openSession(port);
  if (kind === "click_ref") {
    const pt = await resolveRefPoint(ws, action.ref);
    if (!pt) return null;
    await clickAt(ws, pt[0], pt[1], action.button || "left");
    return { ok: true, via: "cdp", kind, point: pt };
  }
  if (kind === "click_point") {
    await clickAt(ws, Number(action.x), Number(action.y), action.button || "left");
    return { ok: true, via: "cdp", kind, point: [Number(action.x), Number(action.y)] };
  }
  if (kind === "type_text") {
    await ws.send("Input.insertText", { text: String(action.text ?? "") });
    return { ok: true, via: "cdp", kind };
  }
  if (kind === "key") {
    const k = parseKeySpec(action.key);
    await sendKey(ws, k);
    return { ok: true, via: "cdp", kind };
  }
  return null;
}

// Try one browser DOM action over loopback CDP. Resolves `{ok:true, via:"cdp", ...}` on success,
// or null when no endpoint/page is reachable, the action is unknown, or anything fails.
export async function tryCdpAction(app, action, opts = {}) {
  const budget = new Promise((resolve) => setTimeout(() => resolve(null), OVERALL_TIMEOUT_MS));
  try {
    return await Promise.race([runAction(app, action, opts).catch(() => null), budget]);
  } catch {
    for (const [port, s] of sessions) { try { s.ws.close(); } catch { /* gone */ } sessions.delete(port); }
    return null;
  }
}
