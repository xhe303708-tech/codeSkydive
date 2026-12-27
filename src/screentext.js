// Reading apps whose accessibility tree is empty. WeChat 4.x, canvases and many games expose only
// the window's own buttons and the menu bar, so `observe` adds the window's text, recognized on the
// Mac (Apple Vision in the native helper), with the pixel each line sits at. An app that is hidden
// or has its main window closed has nothing to read: it is reopened in the background first.
import { platform } from "./platform/index.js";
import { openArgs } from "./platform/darwin.js";
import { guardedApp } from "./keyguard.js";
import { appWindows, describeWindows } from "./wintitles.js";
import { canFront } from "./frontplan.js";
import { compactState } from "./agent/compact-state.js";

// Window chrome every app has; anything else in the window counts as content. Windows (UIA) adds
// panes and the title bar, whose buttons carry display-language names, so everything under a title
// bar is chrome too.
const CHROME = /^\d+ (standard window|window|close button|full screen button|minimize button|zoom button|container|group|toolbar|menu button Window sharing|pane|title bar)\b/;
const TITLE_BAR = /^\d+ title bar\b/;
const depth = (raw) => raw.length - raw.replace(/^\t+/, "").length;

// True when the window part of an AX dump (before the menu bar) holds nothing but chrome.
export function axIsThin(ax) {
  if (!ax) return true;
  const lines = String(ax).split("\n").slice(1);
  let content = 0;
  let under = -1; // depth of the title bar being skipped, or -1
  for (const raw of lines) {
    const line = raw.trim();
    if (/^\d+ menu bar$/.test(line)) break;
    if (under >= 0 && depth(raw) > under) continue;
    under = TITLE_BAR.test(line) ? depth(raw) : -1;
    if (line && !CHROME.test(line)) content++;
  }
  return content === 0;
}

// The OCR lines as text a model without vision can read. Panes (a chat list beside a conversation)
// are split at vertical gaps no line crosses and read one after another, each top to bottom, left
// to right. Each line starts with its centre in frame pixels, which act takes as {click: [x, y]}.
export function formatScreenText(shot, reason) {
  const items = (shot.text ?? []).map((t) => ({
    text: t.text, left: t.x, right: t.x + t.width,
    x: Math.round(t.x + t.width / 2), y: Math.round(t.y + t.height / 2),
  }));
  const head = `Screen text (on-device OCR of a ${shot.width}x${shot.height} frame; ${reason}). ` +
    "One line per text: [x, y] is its centre in frame pixels, which act takes as {click: [x, y]}.";
  if (!items.length) return `${head}\n(no text recognized)`;
  const panes = splitPanes(items, shot.width);
  const out = [head];
  for (const p of panes) {
    p.items.sort((a, b) => Math.round(a.y / 12) - Math.round(b.y / 12) || a.x - b.x);
    if (panes.length > 1) out.push(`-- pane x ${Math.round(p.left)}-${Math.round(p.right)} --`);
    out.push(...p.items.map((r) => `[${r.x}, ${r.y}] ${r.text}`));
  }
  return out.join("\n");
}

// A list beside a main area (chat list | conversation, mailboxes | message): one split at the first
// vertical gap of at least `gap` pixels that no line spans and that leaves at most 45% of the width
// and 3 or more lines on the left. Gaps inside the main area (incoming and outgoing bubbles) stay,
// so a conversation keeps its order. Without such a gap the window is one pane.
export function splitPanes(items, width, gap = 24) {
  const spans = [...items].sort((a, b) => a.left - b.left);
  let right = -Infinity, cut = -1;
  spans.forEach((it, i) => {
    if (cut < 0 && i >= 3 && it.left >= right + gap && right <= 0.45 * width) cut = i;
    right = Math.max(right, it.right);
  });
  const pane = (list) => ({ left: Math.min(...list.map((t) => t.left)), right: Math.max(...list.map((t) => t.right)), items: list });
  return cut < 0 ? [pane(spans)] : [pane(spans.slice(0, cut)), pane(spans.slice(cut))];
}

export const NO_WINDOW = /no (accessible )?window/;

// On macOS `open -g` shows a hidden app and reopens its main window without activating it (the
// front app, focus and pointer stay where they are); on Windows the helper restores it itself.
export { openArgs };
export function reopenInBackground(app, run, os = platform) { return run ? os.reopenApp(app, run) : os.reopenApp(app); }

// ax(app), reopening the app in the background once when it has no window. Returns {ax, reopened}.
export async function axWithReopen(x, app, { run, waitMs = 3000, sleep = delay, os = platform } = {}) {
  try {
    return { ax: await x.ax(app), reopened: false };
  } catch (e) {
    if (!NO_WINDOW.test(e.message)) throw e;
    await reopenInBackground(app, run, os);
    const until = Date.now() + waitMs;
    for (;;) {
      await sleep(250);
      try {
        return { ax: await x.ax(app), reopened: true };
      } catch (e2) {
        if (!NO_WINDOW.test(e2.message) || Date.now() > until) throw e2;
      }
    }
  }
}

function delay(ms) { return new Promise((r) => setTimeout(r, ms)); }

// The helper found nothing below the window's title bar (Windows: with the display asleep, UWP and WinUI
// apps are not laid out, so a freshly started Paint shows only its title bar).
const BLANK = "(The window's screenshot is blank: the app has not drawn its content. Observing again will not change " +
  "that; work from the elements above, or say the window is blank.)";

// observe for both the MCP tool and the built-in agent: {ax, text, png}. text is the AX dump plus,
const nonThinApps = new Map(); // app -> true once an observation saw non-thin UIA (safe to overlap frame)
// when the tree is thin (or ocr is true), the OCR lines; png is the frame when screenshot is true.
export async function observeApp(x, { app, screenshot = false, ocr, max_width, format, quality, compact = false, annotate, wantSig } = {}) {
  const t0 = Date.now();
  const shotFormat = format ?? (compact ? "jpeg" : undefined);
  const frameOpts = (max_width || shotFormat || quality != null || annotate)
    ? { ...(max_width && { maxWidth: max_width }), ...(shotFormat && { format: shotFormat }), ...(quality != null && { quality }), ...(annotate && { annotate }), ...(wantSig === false && { wantSig: false }) }
    : undefined;
  // Legacy executors without screenText fire AX and frame concurrently (P0-3). For executors with
  // screenText, overlap frame only after a prior observation proved this app non-thin; thin-AX OCR
  // captures once via screenText, and awaiting preFrame first keeps screenText's token bound last.
  const canOverlap = screenshot && ocr !== true && typeof x.frame === "function" && (typeof x.screenText !== "function" || nonThinApps.get(app) === true);
  const preFrame = canOverlap ? x.frame(app, frameOpts).catch(() => null) : null;
  let ax = "", reopened = false, elevatedNote = null;
  try { ({ ax, reopened } = await axWithReopen(x, app)); }
  catch (e) {
    // UIPI blocks UIA on elevated targets, not window pixel capture: fall back to screenshot-only observe (still refuse non-elevated errors).
    const msg = String(e?.message ?? e);
    if (!(e?.code === "ELEVATED_TARGET" || e?.elevated === true || /permission:\s*elevated/i.test(msg)) || typeof x.frame !== "function") throw e;
    elevatedNote = `(Accessibility tree unavailable (${msg.slice(0, 180)}): target runs at higher integrity. Use this screenshot with x,y coordinate clicks or press_key; do not use element indices.)`;
  }
  const t1 = Date.now();
  const shown = elevatedNote ?? (compact ? compactState(ax) : ax);
  const parts = [reopened ? `${shown}\n(The app was hidden or its window closed: reopened in the background.)` : shown];
  const thin = axIsThin(ax);
  if (thin) nonThinApps.delete(app); else nonThinApps.set(app, true);
  if (preFrame && (ocr ?? thin)) await preFrame;
  const wantOcr = ocr ?? thin;
  const shot = x.screenText && wantOcr ? (elevatedNote ? await x.screenText(app, frameOpts).catch(() => null) : await x.screenText(app, frameOpts)) : null;
  if (shot) parts.push(formatScreenText(shot, thin ? "this app shows no accessibility content" : "asked for"));
  // WeChat may block every capture of its windows; their titles still name the open chats (the
  // windows act {window} can send to, so only where the foreground route exists).
  const wins = guardedApp(app) && canFront(x) ? describeWindows(app, await (x.appWindows ?? appWindows)(app)) : "";
  if (wins) parts.push(wins);
  let png = null;
  if (screenshot) {
    if (shot) png = shot.png;
    else if (preFrame) png = (await preFrame) ?? await x.frame(app, frameOpts);
    else png = await x.frame(app, frameOpts);
  }
  if (png && x.lastBlank?.(app)) parts.push(BLANK);
  const timing = { state_ms: t1 - t0, image_ms: Date.now() - t1 }; // the AX read; OCR and screenshot
  return { ax, text: parts.join("\n\n"), png, capture_id: x.lastCaptureId?.(app) ?? null, timing };
}
