// OpenCUA-style reflective inner-monologue assistant targets, and ScreenParse
// dense UI-parsing sample builders. Pure functions, no model calls.

// Reflective assistant content: three English sections.
//   Observation:        concise summary from the instruction / recorded marks.
//   Reflection & progress: previous action result (effect / changed ratio /
//                        last-token delta) and, for a miss-recovery step, the
//                        hard-negative mis-click vs the corrected center.
//   Action:             JSON action with absolute pixel coordinates.
export function buildReflectiveContent(sample, _opts = {}) {
  const observation = sample.observation ?? sample.instruction ?? "No observation recorded.";
  const reflection = buildReflection(sample);
  const [x, y] = sample.point ?? [0, 0];
  const action = sample.actionType === "type"
    ? { action: "type", text: sample.label ?? "" }
    : { action: sample.actionType ?? "click", x, y };
  return [
    `Observation: ${observation}`,
    `Reflection & progress: ${reflection}`,
    `Action: ${JSON.stringify(action)}`,
  ].join("\n");
}

function buildReflection(sample) {
  const parts = [];
  if (sample.effect) parts.push(`previous action ended with effect "${sample.effect}"`);
  if (typeof sample.changedRatio === "number") {
    parts.push(`screen changed by ${(sample.changedRatio * 100).toFixed(1)}%`);
  }
  if (sample.lastToken) parts.push(`display delta: "${sample.lastToken}"`);
  const neg = sample.metadata?.hardNegative ?? sample.hardNegative;
  if (neg && Array.isArray(neg.point) && sample.point) {
    parts.push(
      `the earlier click landed at (${neg.point[0]}, ${neg.point[1]}) outside the intended target; ` +
      `correcting to the intended center (${sample.point[0]}, ${sample.point[1]})`
    );
  }
  if (!parts.length) parts.push("no prior action result recorded; proceeding to the target center");
  return parts.join(". ") + ".";
}

// Dense parsing sample: one instruction asking for a JSON list of all kept
// boxes. The kept boxes are attached under `dense`; the exporter renders the
// assistant answer as that JSON array.
export function buildDenseSamples(samples, { boxIoU, maxBoxes = 30, iouThreshold = 0.5 } = {}) {
  const dense = [];
  for (const s of samples) {
    if (!Array.isArray(s.dense) || !s.dense.length) continue;
    const kept = [];
    for (const box of s.dense) {
      if (kept.length >= maxBoxes) break;
      const overlaps = kept.some((k) => boxIoU && boxIoU(k.bbox, box.bbox) >= iouThreshold);
      if (overlaps) continue;
      kept.push({ bbox: box.bbox, label: box.label ?? "", role: box.role ?? "element" });
    }
    dense.push({
      image: s.image,
      instruction: "List every interactive UI element in this screenshot as a JSON array of {bbox:[x1,y1,x2,y2],label,role}.",
      dense: kept,
      screen_size: s.screen_size,
      elementKind: "interactive",
      targetKind: "icon",
      actionType: "parse",
    });
  }
  return dense;
}
