// Seam to Lane 5's `src/vision/coords.js` (pure sync functions, §6.2). The real module is
// statically imported so the agent loop and the vision cascade always share one coordinate
// implementation (one rounding rule, one tokenInfo shape) and never drift apart.
import * as realCoords from "../vision/coords.js";

// Kept for older callers that awaited the module before using it.
export async function loadCoords() { return realCoords; }

export function coords() { return realCoords; }