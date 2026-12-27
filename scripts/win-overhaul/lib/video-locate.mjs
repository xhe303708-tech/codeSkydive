// Locating helpers for the GUI video benchmark. `element`/`hit_test`/`ax` are used ONLY to read
// screen coordinates or labels; every click is a physical mouse `click` (`route:"physical"`,
// `via:"send-input"`), never UIA Invoke and never `open` on a URL. Pure local, zero API calls.
import { browserPidsWithMarker, psSync } from "./gui-launch.mjs";
import { sleep } from "./observe.mjs";

export function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

export function screenToImagePoint(fr, sx, sy) {
  const kx = fr.width / Math.max(1, fr.window.width);
  const ky = fr.height / Math.max(1, fr.window.height);
  return [Math.round(clamp((sx - fr.window.x) * kx, 0, fr.width - 1)),
    Math.round(clamp((sy - fr.window.y) * ky, 0, fr.height - 1))];
}

export function screenRectToCrop(fr, screenRect) {
  const [sx, sy, w, h] = screenRect;
  const x = Math.round(sx - fr.window.x), y = Math.round(sy - fr.window.y);
  const cw = Math.round(w), ch = Math.round(h);
  const rx = clamp(x, 0, Math.max(0, fr.width - 4));
  const ry = clamp(y, 0, Math.max(0, fr.height - 4));
  return [rx, ry, clamp(cw, 8, fr.width - rx), clamp(ch, 8, fr.height - ry)];
}

export async function cleanFrame(client, ctx) {
  return client.call("frame", { ...ctx, max_width: 0, ocr: false,
    annotate: { som: false, rulers: false } }, { timeoutMs: 10000 });
}

export async function somFrame(client, ctx) {
  return client.call("frame", { ...ctx, max_width: 0, ocr: false,
    annotate: { som: true, rulers: false } }, { timeoutMs: 10000 });
}

export async function readAxText(client, ctx) {
  const r = await client.call("ax", ctx, { timeoutMs: 10000 });
  return String(r?.text ?? "");
}

export function windowTitleOf(axText) {
  return String(axText ?? "").match(/^\s*Window:\s*"([^"]+)"/m)?.[1] ?? "";
}

export async function uiaFind(client, ctx, want, timeoutMs = 4000) {
  // `element` resolves against the cached element store of the last `ax` for app.pid, so refresh
  // `ax` first: guarantees fresh coordinates and accurate absence checks for hidden modals.
  try { await client.call("ax", { ...ctx }, { timeoutMs: 10000 }); } catch { return null; }
  try { return await client.call("element", { ...ctx, want }, { timeoutMs }); }
  catch { return null; }
}

export async function hitAt(client, ctx, sx, sy) {
  try { return await client.call("hit_test", { ...ctx, x: Math.round(sx), y: Math.round(sy) }, { timeoutMs: 4000 }); }
  catch { return null; }
}

export async function clickScreenPoint(bench, ctx, fr, sx, sy, label, counters) {
  const target = screenToImagePoint(fr, sx, sy);
  const size = { width: fr.width, height: fr.height };
  bench.guard.beginAction();
  let r;
  try {
    r = await bench.client.call("click", { ...ctx, target, size, route: "physical",
      verify: false, count: 1 }, { timeoutMs: 10000 });
  } finally { bench.guard.endAction(); }
  counters.mouseClicks++;
  if (r?.via === "send-input") counters.sendInputClicks++;
  else counters.nonSendInputInputOps++;
  return { label, via: r?.via ?? null, point: r?.point ?? null, screenTarget: [Math.round(sx), Math.round(sy)], imageTarget: target };
}

export async function clickUiaWant(bench, ctx, want, label, counters) {
  const el = await uiaFind(bench.client, ctx, want);
  if (!el || el.x == null || el.y == null) return { clicked: false, found: false, label };
  const fr = await cleanFrame(bench.client, ctx);
  const r = await clickScreenPoint(bench, ctx, fr, el.x, el.y, label, counters);
  return { ...r, clicked: true, found: true, elementLabel: el.label ?? null, elementXY: [el.x, el.y] };
}

export async function typeSearchText(bench, ctx, text, counters) {
  bench.guard.beginAction();
  try {
    const ca = await bench.client.call("key", { ...ctx, key: "ctrl+a", route: "physical" }, { timeoutMs: 8000 });
    if (ca?.via !== "send-input") counters.nonSendInputInputOps++;
    await sleep(80);
    const t = await bench.client.call("type", { ...ctx, text, method: "unicode", route: "physical" },
      { timeoutMs: 20000 });
    if (t?.via && t.via !== "send-input") counters.nonSendInputInputOps++;
    return t?.via ?? null;
  } finally { bench.guard.endAction(); }
}

export async function pressPhysicalKey(bench, ctx, key, counters) {
  bench.guard.beginAction();
  let r;
  try { r = await bench.client.call("key", { ...ctx, key, route: "physical" }, { timeoutMs: 8000 }); }
  finally { bench.guard.endAction(); }
  if (r?.via !== "send-input") counters.nonSendInputInputOps++;
  return r?.via ?? null;
}

// Keep bctx pointed at the foreground browser HWND belonging to this isolated run's marker PIDs.
// Handles Bilibili search/card target=_blank opening a new tab (same HWND) or new browser window.
export function syncBrowserContext(bctx, marker) {
  try {
    const pids = browserPidsWithMarker(marker);
    if (!pids.length) return bctx;
    const fgJson = psSync(`Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public class FG{[DllImport("user32.dll")]public static extern IntPtr GetForegroundWindow();[DllImport("user32.dll")]public static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);}'; $h=[FG]::GetForegroundWindow(); $u=0; [FG]::GetWindowThreadProcessId($h,[ref]$u)|Out-Null; @{ hwnd=[int64]$h; pid=[int64]$u } | ConvertTo-Json -Compress`).stdout.trim();
    const fg = JSON.parse(fgJson || "{}");
    if (fg.hwnd && pids.includes(Number(fg.pid))) {
      bctx.window = Number(fg.hwnd);
      bctx.pid = Number(fg.pid);
    }
  } catch { /* keep current bctx */ }
  return bctx;
}

export function mean(arr) { return arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0; }
