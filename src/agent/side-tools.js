// Non-actuating side tools dispatched from RunTools: temporary marks, persistent guidance annotations,
// point forwarding, and the pre-action approach cursor hint shared with Action speed pre-glide timing.
import { forwardPoints, markScreen } from "../point/agent-tool.js";
import { annotateScreen, clearAnnotationsTool } from "./annotations.js";
import { readActionSpeed, preGlideMsFor } from "../action-speed.js";

export async function runPointTool(p, r) {
  if (p.mark) return { text: await markScreen({ args: p.mark, context: r.context, emit: r.emit, points: r.rt.points }) };
  if (p.annotate) return { text: await annotateScreen({ args: p.annotate, context: r.context, rt: r.rt, points: r.rt.points }) };
  if (p.clearAnnotations) return { text: await clearAnnotationsTool({ args: p.clearAnnotations, rt: r.rt }) };
  return { text: await forwardPoints(r.rt.points, p.forward) };
}


export const clickPreGlideMs = () => preGlideMsFor(0, readActionSpeed());
