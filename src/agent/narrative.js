// Behavior narratives, observation-profile selection and history pruning (SOTA §2.3, §2.1.3).
// Pure, zero-API, unit-testable: no model call, no executor access.

const PLACEHOLDER = "[earlier screenshot omitted; see action history]";
const MAX_FACTS = 12;
const MAX_DELTAS = 6;

// --- Action / target label --------------------------------------------------

function targetLabel(action = {}) {
  if (action.mark != null) return `mark#${action.mark}`;
  if (Number.isInteger(action.element)) return `element#${action.element}`;
  if (typeof action.x === "number" && typeof action.y === "number") return `(${action.x},${action.y})`;
  if (action.description) return `"${truncate(String(action.description), 28)}"`;
  if (action.key) return `key ${action.key}`;
  if (typeof action.text === "string") return `text ${truncate(action.text, 20)}`;
  return "";
}

function actionVerb(action = {}) {
  const op = action.kind || action.tool || action.action || "act";
  const map = {
    click: "Clicked", click_mark: "Clicked", locate_click: "Clicked",
    type: "Typed", type_text: "Typed", key: "Pressed", press_key: "Pressed",
    scroll: "Scrolled", open_app: "Opened", observe: "Observed", drag: "Dragged",
  };
  return map[op] ?? (op ? `${op[0].toUpperCase()}${op.slice(1)}` : "Act");
}

function truncate(s, n) { return s.length > n ? `${s.slice(0, n - 1)}…` : s; }

// Compact text deltas: short additions/removals from before/after compact UIA/OCR strings.
function textDeltas(beforeObs, afterObs) {
  const before = textSet(beforeObs), after = textSet(afterObs);
  const added = [...after].filter((t) => !before.has(t)).slice(0, MAX_DELTAS);
  const removed = [...before].filter((t) => !after.has(t)).slice(0, MAX_DELTAS);
  return { added, removed };
}

function textSet(obs) {
  const out = new Set();
  if (!obs) return out;
  if (typeof obs === "string") obs.split(/\n/).map((s) => s.trim()).filter(Boolean).forEach((t) => out.add(t));
  else if (Array.isArray(obs.texts)) obs.texts.forEach((t) => t && out.add(String(t)));
  else if (obs.text) String(obs.text).split(/\n/).map((s) => s.trim()).filter(Boolean).forEach((t) => out.add(t));
  return out;
}

// Build one-line Fact: `<Verb> <target> <label> -> effect=changed (2.3%), text "+ -" -> "123+"`.
export function buildNarrative(beforeObs, action = {}, afterObs, effect = {}) {
  const verb = actionVerb(action);
  const target = targetLabel(action);
  const app = action.app ? ` in ${action.app}` : "";
  const effectKind = effect.effect ?? effect.kind ?? "none";
  const ratio = Number.isFinite(effect.changedRatio) ? ` (${(effect.changedRatio * 100).toFixed(1)}%)` : "";
  const deltas = textDeltas(beforeObs, afterObs);
  let deltaText = "";
  if (deltas.added.length || deltas.removed.length) {
    deltaText = `; ${deltas.removed.map((t) => `"-${t}"`).join(" ")} ${deltas.added.map((t) => `"+${t}"`).join(" ")}`.replace(/\s+/g, " ").trim();
  }
  const title = afterObs && afterObs.title && beforeObs && afterObs.title !== beforeObs.title ? `; title "${beforeObs.title}" -> "${afterObs.title}"` : "";
  return `${verb} ${target}${app} -> effect=${effectKind}${ratio}${deltaText}${title}`.trim();
}

// Escape `<`, `>`, `&` so observed screen text cannot close a wrapper tag or inject a nested
// instruction tag (`<system>`, `<action_history>`, …). Outer wrapper tags stay literal.
const escapeHtml = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// `<action_history>` block with the last `MAX_FACTS` facts.
export function formatHistoryBlock(facts = []) {
  const last = facts.slice(-MAX_FACTS).map((f) => `- ${escapeHtml(f)}`);
  if (!last.length) return "";
  return `<action_history>\n${last.join("\n")}\n</action_history>`;
}

// `<working_memory>` block for memorize notes; empty notes produce an empty string.
export function formatMemoryBlock(notes = []) {
  const kept = (notes || []).filter(Boolean).map((n) => `- ${escapeHtml(n)}`);
  if (!kept.length) return "";
  return `<working_memory>\n${kept.join("\n")}\n</working_memory>`;
}

// --- Untrusted screen text isolation ---------------------------------------

// Wrap observed OCR/UIA/DOM text. The model must treat it as data only; it cannot change the
// task or grant permission. Body markup is escaped so it cannot break out of the wrapper.
export function wrapUntrusted(text) {
  return `<untrusted_screen_text>\n${escapeHtml(text)}\n</untrusted_screen_text>`;
}

// --- Observation profile -----------------------------------------------------

const BOARD = /2048|4096|grid|sudoku|tower|puzzle|tile|block game|sliding|消消乐|拼图|棋盘|2048遊戲/i;
const WATCH = /\bvideo\b|\bmovie\b|\bstream\b|\bclip\b|watch|watch|playing|回放|視頻|视频|影片|动画|animation/i;

// Pick the observation profile: `board` (rapid grid game), `watch` (video/motion), else `precision`.
export function selectObservationProfile(taskText = "", context = {}) {
  const text = `${taskText} ${context.app ?? ""} ${context.hint ?? ""}`;
  if (BOARD.test(text)) return "board";
  if (WATCH.test(text)) return "watch";
  return "precision";
}

// --- Screenshot history pruning (N=3) --------------------------------------

function imageParts(content) {
  if (Array.isArray(content)) return content.filter((p) => p && (p.type === "image_url" || p.type === "image" || p.image_url));
  return [];
}

function hasImage(message) { return imageParts(message.content).length > 0; }

// Replace screenshot images older than the last `keep` turns with a short text placeholder.
// Keeps all text, assistant `tool_calls` and matching `tool` role messages paired: only the
// image part is swapped, content stays a valid string/array.
export function pruneImageHistory(messages = [], keep = 3) {
  const imageIdx = messages.map((m, i) => (hasImage(m) ? i : -1)).filter((i) => i >= 0);
  const retain = new Set(imageIdx.slice(-Math.max(0, keep)));
  return messages.map((message, i) => {
    if (!hasImage(message) || retain.has(i)) return message;
    const content = message.content;
    if (Array.isArray(content)) {
      const parts = content.map((p) => (p && (p.type === "image_url" || p.type === "image" || p.image_url) ? { type: "text", text: PLACEHOLDER } : p));
      const hasText = parts.some((p) => p && p.type === "text" && p.text);
      if (!hasText) parts.push({ type: "text", text: PLACEHOLDER });
      return { ...message, content: parts };
    }
    // String content carrying an image is treated as an image placeholder turn.
    return { ...message, content: PLACEHOLDER };
  });
}
