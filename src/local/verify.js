// Local outcome verification after a click (contract v2 section 6.3). A snapshot before and after
// the action carries an optional luma signature / changed ratio, the focused UIA node (label, role,
// value) and whether the target disappeared. This module compares them and reports whether the
// screen changed, whether the expected outcome looks met, and a detail string for the recovery ladder.
//
// Snapshots are injected, so tests pass plain objects; no frame capture or model call happens here.

const CHANGE_FLOOR = 0.02; // a 2% pixel-region change counts as "changed"

function sameFocus(a, b) {
  if (!a || !b) return false;
  return a.label === b.label && a.role === b.role && a.value === b.value;
}

/** Pixel-region change between two snapshots, from an explicit ratio or signature difference. */
export function changedRatio(before, after) {
  if (typeof before?.changedRatio === "number" && typeof after?.changedRatio === "number") {
    return Math.max(after.changedRatio - before.changedRatio, after.changedRatio);
  }
  if (before?.signature && after?.signature) return sigDiff(before.signature, after.signature);
  return null;
}

function sigDiff(a, b) {
  const len = Math.min(a.length, b.length);
  if (!len) return null;
  let diff = 0;
  for (let i = 0; i < len; i++) diff += Math.abs(a[i] - b[i]);
  return Math.min(1, diff / (len * 255));
}

function focusChanged(before, after) {
  return Boolean(before?.focus || after?.focus) && !sameFocus(before?.focus, after?.focus);
}

/**
 * Compare before/after snapshots.
 * @param {object} before
 * @param {object} after
 * @param {{targetLabel?:string, targetGone?:boolean, expectChange?:boolean}} [expected]
 * @returns {{progress:"changed"|"unchanged"|"unknown", expectedMet:boolean|null, signalDetail:string}}
 */
export function verifyClickOutcome(before, after, expected = {}) {
  const ratio = changedRatio(before, after);
  const focus = focusChanged(before, after);
  const targetGone = after?.targetGone === true;

  const pixelChanged = ratio != null && ratio >= CHANGE_FLOOR;
  const anyChange = pixelChanged || focus || targetGone;

  let progress;
  if (ratio == null && !focus && !("targetGone" in (after ?? {}))) progress = "unknown";
  else progress = anyChange ? "changed" : "unchanged";

  let expectedMet = null;
  if (expected.expectChange === true) expectedMet = anyChange;
  else if (expected.expectChange === false) expectedMet = !anyChange;
  if (expected.targetGone === true && !targetGone) expectedMet = false;

  const detail = [
    `pixelRatio=${ratio == null ? "n/a" : ratio.toFixed(3)}`,
    `focus=${focus ? "changed" : "same"}`,
    `targetGone=${targetGone}`,
  ].join(", ");

  return { progress, expectedMet, signalDetail: detail };
}
