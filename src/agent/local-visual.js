// Visual cursor targets for local fast runs ("打开浏览器", "打开浏览器并打开…").
// The browser/app is opened programmatically for speed; these helpers put the virtual cursor on the
// resulting window and include its HWND/frame so the CUA-style overlay can draw the window border
// and pointer at the exact action point (still a visual click, not physical mouse input).
export async function localVisualTarget(runs, app) {
  const x = runs?.rt?.engine?.x;
  if (!x) return null;
  try {
    let raw = null;
    if (typeof x.op === "function") raw = await x.op("window", { app }, 1500);
    else if (typeof x.windowFrame === "function") raw = await x.windowFrame(app);
    if (!raw || !(raw.width > 0) || !(raw.height > 0)) return null;
    const frame = { x: raw.x, y: raw.y, width: raw.width, height: raw.height };
    const window = raw.windowId ?? raw.id ?? null;
    const px = Math.round(frame.x + Math.min(frame.width - 20, Math.max(20, frame.width * 0.32)));
    const py = Math.round(frame.y + Math.min(frame.height - 12, 24));
    return { app, point: [px, py], frame, ...(window != null && { window }) };
  } catch {
    return null;
  }
}

export async function localClickPoint(runs, app) {
  return (await localVisualTarget(runs, app))?.point ?? null;
}

function windowFields(target) {
  if (!target) return {};
  return {
    ...(target.window != null && { window: target.window }),
    ...(target.frame && {
      window_frame: {
        x: target.frame.x, y: target.frame.y, width: target.frame.width, height: target.frame.height,
      },
    }),
  };
}

export function approachEvent(app, label, point, agentId, target = null) {
  return {
    type: "approach", app, action: "approach", approach: true, label,
    point, x: point[0], y: point[1], agent: "codeSkydive", agent_id: agentId,
    ...windowFields(target),
  };
}

export function clickEvent(app, label, point, agentId, target = null) {
  return {
    type: "step", app, action: "click", label,
    point, x: point[0], y: point[1], agent: "codeSkydive", agent_id: agentId,
    ...windowFields(target),
  };
}
