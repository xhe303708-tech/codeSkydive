// Interactive-first dataset balancing (ShowUI rebalance principle).
//
// Tags each sample with `elementKind` / `targetKind` / `actionType`, then
// resamples a deterministic, seeded subset so that:
//   * interactive : text ≈ `interactiveTextRatio` : 1 (default 3:1);
//   * dominant `click` action share stays at or below `clickCap` (default 0.55)
//     by downsampling click samples; under-represented type/key/scroll/drag
//     samples are kept.
//
// Selection is seeded (`seed`) so the same input + seed reproduces the same
// retained order and subset. No augmentation, no model calls.
import { mulberry32 } from "./synthetic-targets.mjs";

const INTERACTIVE_GROUPS = new Set([
  "button", "icon", "menu", "toolbar", "input", "link", "checkbox", "combobox", "tab",
]);
const ICON_GROUPS = new Set(["icon"]);
const INPUT_GROUPS = new Set(["input", "combobox", "checkbox", "textbox", "edit"]);

export function classifySample(sample) {
  const group = sample.group ?? "";
  const targetKind = sample.targetKind
    ?? (ICON_GROUPS.has(group) ? "icon" : INPUT_GROUPS.has(group) ? "input" : "text-label");
  const elementKind = sample.elementKind
    ?? (INTERACTIVE_GROUPS.has(group) ? "interactive" : "text");
  const actionType = sample.actionType
    ?? (INPUT_GROUPS.has(group) || targetKind === "input" ? "type" : "click");
  return { elementKind, targetKind, actionType };
}

// Deterministically keep `keep` items from `pool`, preserving original order.
function selectDeterministic(pool, keep, rng) {
  if (keep >= pool.length) return pool.slice();
  const chosen = new Set();
  while (chosen.size < keep) {
    chosen.add(Math.floor(rng() * pool.length));
  }
  return pool.filter((_, i) => chosen.has(i));
}

export function balanceSamples(samples, opts = {}) {
  const { interactiveTextRatio = 3, clickCap = 0.55, seed = 42 } = opts;
  const rng = mulberry32(seed);
  const tagged = samples.map((sample) => ({ sample, cls: classifySample(sample) }));

  const interactive = tagged.filter((t) => t.cls.elementKind === "interactive");
  const text = tagged.filter((t) => t.cls.elementKind === "text");

  // interactive : text ≈ R : 1. Keep all interactive; downsample text only.
  const textTarget = Math.round(interactive.length / Math.max(1, interactiveTextRatio));
  const keptText = text.length > textTarget ? selectDeterministic(text, textTarget, rng) : text;

  let retained = [...interactive, ...keptText];

  // Cap the dominant click share; keep every non-click action.
  const clicks = retained.filter((t) => t.cls.actionType === "click");
  const nonClicks = retained.filter((t) => t.cls.actionType !== "click");
  const clickFraction = clicks.length / retained.length;
  // Only downsample clicks when there are non-click actions to balance toward;
  // otherwise the cap would wipe the set (no type/key/scroll/drag to keep).
  if (clickFraction > clickCap && nonClicks.length > 0) {
    const clickTarget = Math.round((clickCap / Math.max(0.01, 1 - clickCap)) * nonClicks.length);
    const keptClicks = clicks.length > clickTarget ? selectDeterministic(clicks, clickTarget, rng) : clicks;
    retained = [...keptClicks, ...nonClicks];
  }

  const out = retained.map((t) => ({
    ...t.sample,
    elementKind: t.cls.elementKind,
    targetKind: t.cls.targetKind,
    actionType: t.cls.actionType,
  }));

  const actionCounts = {};
  for (const t of retained) actionCounts[t.cls.actionType] = (actionCounts[t.cls.actionType] ?? 0) + 1;
  const clickShare = out.length ? (actionCounts.click ?? 0) / out.length : 0;
  const reportedRatio = keptText.length ? interactive.length / keptText.length : null;

  return {
    samples: out,
    stats: {
      interactive: interactive.length,
      text: text.length,
      retained: out.length,
      clickShare,
      actionCounts,
      interactiveTextRatio: reportedRatio,
    },
  };
}
