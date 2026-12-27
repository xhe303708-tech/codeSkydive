// Adaptive pacing (§6.3): small safe batches only. Pure helpers, no executor access.
// - Keyboard text entry and non-destructive key presses into an already focused field may batch
//   up to MAX_BATCH_INPUT actions; mouse clicks are never blind-batched beyond MAX_BATCH_CLICKS
//   without a verification / re-observation between them.
export const MAX_BATCH_INPUT = 6;
export const MAX_BATCH_CLICKS = 2;

const INPUT_OPS = /^(type|type_text|key|press_key|enter|tab|escape)$/i;
const DESTRUCTIVE_KEY = /^(Escape|Delete|Backspace|ctrl\+a|cmd\+a|Return|Enter)$/i;
// Steps that must never ride in a speculative batch.
const NON_BATCHABLE = /^(open_app|activate_app|quit_app|close_app|scroll|drag|draw|fill_password|locate_click|open_web|open_settings|product_docs|forward_points|mark_screen|change_settings|resize_bar)$/i;

// Engine plan steps: a `type` text entry or a `key` press is the only batchable shape.
function stepKind(step = {}) {
  if ("type" in step) return "type_text";
  if ("key" in step) return "press_key";
  if (step.click != null || step.x != null) return "click";
  return step.tool || step.action || step.kind || "";
}

// Is this step a pure keyboard input that may ride in a small batch?
export function isSafeBatchInput(step = {}) {
  if ("type" in step) return typeof step.type === "string" && !DESTRUCTIVE_KEY.test(step.type);
  if ("key" in step) return !DESTRUCTIVE_KEY.test(String(step.key));
  return false;
}

// Blind coordinate clicks (no mark/element/description, or raw [x, y] target) cannot be pre-validated.
function isBlindClick(step = {}) {
  if (step.click != null) {
    if (typeof step.click === "number") return false;
    if (Array.isArray(step.click)) return true;
    if (typeof step.click === "object") return step.click.mark == null && step.click.element == null;
  }
  if (step.mark != null || step.element != null || step.description) return false;
  return "click" in step || "point" in step || "x" in step;
}

function isTargetedClick(step = {}) {
  return !isBlindClick(step) && (step.click != null || step.mark != null || step.element != null || step.point != null);
}

// Why a step may not be batched; "" when it is batchable.
export function batchBlockReason(step = {}) {
  const op = String(stepKind(step));
  if (NON_BATCHABLE.test(op)) return `step ${op} is not a safe batch action`;
  if (step.open_app || step.quit || step.scroll || step.drag || step.draw || step.fill_password) return `step ${op} is not a safe batch action`;
  if (step.modifiers || step.option != null) return "modifier or option clicks must run alone";
  if (step.button && step.button !== "left") return "non-left button clicks must run alone";
  if (isBlindClick(step)) return "blind coordinate click needs verification between actions";
  if (isTargetedClick(step)) return ""; // safe targeted click, bounded by batchLimit
  if (!isSafeBatchInput(step)) return "non-keyboard or destructive action must run alone";
  return "";
}

// How many actions may run together before the next result must be observed.
export function batchLimit(steps = []) {
  const clicks = steps.filter((s) => s && isTargetedClick(s)).length;
  if (clicks > 0) return MAX_BATCH_CLICKS;
  return MAX_BATCH_INPUT;
}

// Split a planned list of atomic actions into verified-safe batches; blockers run in singleton batches.
export function planBatches(steps = []) {
  const batches = [];
  let current = [];
  for (const step of steps) {
    if (batchBlockReason(step)) {
      if (current.length) { batches.push(current); current = []; }
      batches.push([step]);
      continue;
    }
    if (current.length >= batchLimit(current)) { batches.push(current); current = []; }
    current.push(step);
  }
  if (current.length) batches.push(current);
  return batches;
}

// Validate a proposed batch ahead of execution. Returns the safe prefix that may run and the
// first blocker: `{ executed: [...], stoppedAt: index|null, reason: string }`. The runtime
// pre-validates each kept step against live UIA state (exists/enabled/visible, same HWND); this
// pure check only rejects structurally non-batchable steps.
export function validateBatch(steps = []) {
  const executed = [];
  for (let i = 0; i < steps.length; i++) {
    const reason = batchBlockReason(steps[i]);
    if (reason) return { executed, stoppedAt: i, reason };
    executed.push(steps[i]);
  }
  return { executed, stoppedAt: null, reason: "" };
}
