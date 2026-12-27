// Shared step-event enrichment for the HUD's agent cursors: maps raw client/model ids to
// friendly display names and resolves step targets (pixel or AX element) to global screen points.
import { toScreen } from "./executor/window.js";
import { parseAxLine } from "./executor/axframe.js";

const AGENT_NAMES = new Map([
  ["claude-code", "Claude Code"],
  ["claude-code-channel", "Claude Code"],
  ["claude", "Claude Code"],
  ["codex", "Codex"],
  ["codex-cli", "Codex"],
  ["openai-codex", "Codex"],
  ["grok", "Grok"],
  ["grok-cli", "Grok"],
  ["grok-bot", "Grok Bot"],
  ["workbuddy", "WorkBuddy"],
  ["work-buddy", "WorkBuddy"],
  ["doubao", "Doubao"],
  ["doubao-work", "Doubao"],
  ["dsh", "DeepSeek"],
  ["dsh-mcp-client", "DeepSeek"],
  ["deepseek-harness", "DeepSeek"],
  ["antigravity", "Antigravity"],
  ["agy", "Antigravity"],
  ["cursor", "Cursor"],
]);

// Map a raw client id (with optional /version) to a friendly display name; unknown ids stay as given.
export function agentName(raw) {
  const s = String(raw ?? "").trim();
  if (!s || s === "unknown") return "MCP Agent";
  const lower = s.toLowerCase();
  const base = lower.split("/")[0].trim();
  return AGENT_NAMES.get(lower) ?? AGENT_NAMES.get(base) ?? s;
}

/** Target window metadata for a HUD step: the native HWND plus its screen rectangle in physical pixels. */
export function windowTarget(frame) {
  if (!frame) return {};
  const id = frame.id ?? frame.windowId ?? null;
  return {
    ...(id != null && { window: id }),
    window_frame: { x: frame.x, y: frame.y, width: frame.width, height: frame.height },
  };
}

// Resolve a plan step into a HUD step event in global screen points: pixel targets convert through
// the window frame; element targets use their AX label and centre when Accessibility can reach them.
export async function resolveStep(x, latestAx, { app, action, point, size, label, count, hold_ms, to }) {
  // Reuse the window bound to the last screenshot. Element-centre clicks do not need it to compute
  // their point, but the HUD does need it to put the CUA pointer over the operated window rather
  // than over whichever unrelated window happens to be topmost at that screen position.
  const cached = x.lastWindow?.(app) ?? x.windows?.get?.(app) ?? null;
  const idx = /^element (\d+)$/.exec(label ?? "")?.[1];
  const line = idx && new RegExp(`^\\s*${idx} (.*)$`, "m").exec(latestAx ?? "")?.[1];
  const el = line ? parseAxLine(line) : null;
  // An element's own centre is already in global screen points: it needs neither the window frame
  // nor the frame's pixel size. Avoid both helper calls in that common case.
  const centre = el && x.elementCentre ? await x.elementCentre(app, el).catch(() => null) : null;
  if (el) label = el.label;
  if (centre?.point) {
    const target = cached ?? (x.windowFrame ? await x.windowFrame(app).catch(() => null) : null);
    return { type: "step", app, action, point: centre.point, x: centre.point[0], y: centre.point[1], ...(label && { label }), ...(count != null && { count }), ...(hold_ms != null && { hold_ms }), ...windowTarget(target) };
  }
  // The frame of the last screenshot already carries the window's screen position: no second
  // helper round trip just to place the HUD's cursor. Executors keep that window on `windows`
  // (native.js), or may expose it directly as lastWindow().
  const frame = cached ?? (x.windowFrame ? await x.windowFrame(app).catch(() => null) : null);
  // Keyboard and text steps have no pointer target of their own. Keep the agent cursor visible on the app
  // window instead of making those operations look like they happen with no agent at all.
  if (!point && !el && frame && ["key", "press_key", "type", "type_text", "open"].includes(action)) {
    const centre = [frame.x + frame.width / 2, frame.y + frame.height / 2];
    return { type: "step", app, action, point: centre, x: centre[0], y: centre[1], ...(label && { label }), ...windowTarget(frame) };
  }
  let sz = size ?? (point ? x.lastSize?.(app) : null);
  if (point && !sz && x.frame) sz = await x.frame(app).then(() => x.lastSize?.(app)).catch(() => null);
  const screen = toScreen(point, sz, frame);
  const screenTo = to ? toScreen(to, sz, frame) : null;
  return {
    type: "step",
    app,
    action,
    ...(screen && { point: screen, x: screen[0], y: screen[1] }),
    ...(screenTo && { to: screenTo, to_x: screenTo[0], to_y: screenTo[1] }),
    ...(count != null && { count }),
    ...(hold_ms != null && { hold_ms }),
    ...(label && { label }),
    ...windowTarget(frame),
  };
}
