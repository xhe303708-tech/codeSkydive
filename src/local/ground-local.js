// Runtime local-first grounding and screenshot privacy bridge (contract v2 §7, §8).
// Execution order for `locate_click`:
//   1. Local UIA/OCR label match on native SoM marks (0 model calls, screenshot never leaves PC).
//   2. Running local loopback vision model (MAI-UI or a loopback custom endpoint), only when enabled.
//   3. Cloud vision grounding — skipped entirely in `local-only` mode or when the privacy guard flags
//      a password focus / password manager / credential prompt window.
//
// Fail-open safety (rule 8): a legacy executor exposing only the legacy `locate`/`ax`/`frame` surface
// is treated as having no native probe bridge; probes are bounded by a cleared timer and any probe
// failure falls back to a safe "no local hit" instead of throwing or withholding a screenshot. The
// local VLM hot path never starts a server or triggers a download: it uses an already-ready handle or
// a validated loopback custom endpoint only.
import { matchLocalText } from "./text-match.js";
import { inspectPrivacy } from "./privacy-guard.js";
import { callLocalModel } from "./maiui-client.js";
import { perceiveLocally } from "./perceive.js";
import { readPackSettings, planningMode, isLocalBrain } from "./loop-dcc.js";

const LOOPBACK = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/i;
export const isLoopbackUrl = (u) => LOOPBACK.test(String(u ?? ""));

const SNAP_ROLES = /^(button|menu item|tab item|hyperlink|check box|radio button|combo box|list item|split button|toggle button)$/i;

// A real native bridge exposes the frame/token binding surface; legacy fakes expose only legacy calls.
function nativeCapable(x) {
  return typeof x?.observeFrame === "function" || typeof x?.lastToken === "function";
}

// Bounded probe: settle when the probe settles or the budget elapses; the timer is always cleared so a
// stray timer never keeps the process alive. Never rethrows.
function bounded(promise, budgetMs, label) {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve({ ok: false, value: null, timedOut: true });
    }, budgetMs);
    const done = (value, ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok, value, timedOut: false });
    };
    Promise.resolve(promise).then((v) => done(v, true)).catch(() => done(null, false));
    void label;
  });
}

/** Convert unpadded-content pixel point to uncropped source pixel coords using a frame token. */
export function contentToSource([cx, cy], token) {
  const cw = token?.contentWidth || token?.sourceWidth || 1;
  const ch = token?.contentHeight || token?.sourceHeight || 1;
  const cropW = token?.cropSourceWidth ?? token?.sourceWidth ?? cw;
  const cropH = token?.cropSourceHeight ?? token?.sourceHeight ?? ch;
  const ox = token?.cropOrigin?.[0] ?? 0, oy = token?.cropOrigin?.[1] ?? 0;
  return [ox + cx * (cropW / cw), oy + cy * (cropH / ch)];
}

/** Convert native SoM `bbox` [x,y,w,h] in content pixels to `{x0,y0,x1,y1}` boxes in source pixels. */
export function marksToSourceTargets(token) {
  const out = [];
  for (const m of token?.marks ?? []) {
    const label = String(m.label ?? m.name ?? "").trim();
    const b = m.bbox;
    if (!label || !Array.isArray(b) || b.length < 4) continue;
    const [x0, y0] = contentToSource([b[0], b[1]], token);
    const [x1, y1] = contentToSource([b[0] + b[2], b[1] + b[3]], token);
    const center = m.center ? contentToSource(m.center, token) : null;
    out.push({ id: m.id, text: label, role: m.control_type || m.source || "", box: [x0, y0, x1, y1],
      center, sourceBox: b, source: m.source || "uia", rawMark: m });
  }
  return out;
}

/** Snap an uncropped source point to a button-like UIA mark centre when it lands inside that button. */
export function snapPointToControl(pointSrc, token) {
  if (!token || !Array.isArray(token.marks) || !Array.isArray(pointSrc)) return pointSrc;
  const ox = token.cropOrigin?.[0] ?? 0, oy = token.cropOrigin?.[1] ?? 0;
  const cw = token.contentWidth || token.sourceWidth || 1, ch = token.contentHeight || token.sourceHeight || 1;
  const cropW = token.cropSourceWidth ?? token.sourceWidth ?? cw, cropH = token.cropSourceHeight ?? token.sourceHeight ?? ch;
  const px = (pointSrc[0] - ox) * (cw / cropW), py = (pointSrc[1] - oy) * (ch / cropH);
  for (const m of token.marks) {
    if (m.source !== "uia" || !SNAP_ROLES.test(String(m.control_type ?? ""))) continue;
    const b = m.bbox;
    if (!Array.isArray(b) || b.length < 4 || b[2] <= 2 || b[3] <= 2) continue;
    if (px >= b[0] && px <= b[0] + b[2] && py >= b[1] && py <= b[1] + b[3]) {
      const [sx, sy] = contentToSource([b[0] + b[2] / 2, b[1] + b[3] / 2], token);
      return [Math.round(sx), Math.round(sy)];
    }
  }
  return pointSrc;
}

async function uiaTargets(x, app) {
  try {
    const ax = typeof x?.ax === "function" ? await x.ax(app ?? x?.app) : null;
    const nodes = ax?.elements ?? ax?.nodes ?? ax?.controls ?? [];
    return nodes.map((n) => ({
      id: n.id ?? `uia-${n.index}`, text: n.title ?? n.name ?? n.text ?? "",
      role: n.role ?? n.control_type ?? null, box: n.rect ?? n.box, source: "uia",
    })).filter((n) => n.box);
  } catch { return []; }
}

async function ocrTargets(x, app) {
  try {
    const shot = typeof x?.screenText === "function" ? await x.screenText(app ?? x?.app, { ocr: true }) : null;
    return (shot?.text ?? []).map((t) => ({
      id: `ocr-${t.x}-${t.y}`, text: t.text ?? "", role: "text",
      box: [t.x, t.y, t.x + t.width, t.y + t.height], source: "ocr",
    }));
  } catch { return []; }
}

/** Merged local UIA/OCR targets for non-mark matching; all probes fail open to an empty list. */
export async function localGroundTargets(x, app) {
  const [uia, ocr] = await Promise.all([uiaTargets(x, app), ocrTargets(x, app)]);
  return perceiveLocally({ uia, ocr }).targets;
}

/** Read focused-password state and window/process names for `inspectPrivacy`. Never throws; fails open. */
export async function inspectAppPrivacy(x, app, token = null) {
  let isPassword = false;
  // Probe the real focus op only on a real native bridge; legacy fakes are assumed clean.
  if (typeof x?.typeTarget === "function" && (nativeCapable(x) || typeof x?.canonicalKey === "function")) {
    const r = await bounded(x.typeTarget(app), 1000, "typetarget timeout");
    if (r.ok) isPassword = Boolean(r.value?.secure ?? r.value?.focus_secure ?? r.value?.isPassword);
  }
  const windowTitle = token?.window?.title ?? token?.window?.name ?? "";
  const processName = String(x?.canonicalKey?.(app) || app || "");
  return inspectPrivacy({ uiaFocused: { isPassword }, windowTitle, processName });
}

/** Gate for screenshots about to be attached to a planner request. Loopback brains stay local. */
export async function plannerScreenshotGate({ x, app, brain, token = null, packsFile } = {}) {
  if (isLocalBrain(brain)) return { withhold: false, reason: "local-brain" };
  const mode = planningMode(packsFile);
  if (mode === "local-only") {
    return { withhold: true, reason: "local-only mode: planner screenshots stay on this PC" };
  }
  const privacy = await inspectAppPrivacy(x, app, token);
  if (privacy.blocked) return { withhold: true, reason: privacy.reason };
  return { withhold: false, reason: privacy.reason };
}

function loopbackBaseUrl(customUrl) {
  if (!customUrl) return null;
  try {
    const u = new URL(customUrl);
    if (u.protocol !== "http:") return null;
    const host = u.hostname.toLowerCase().replace(/\.$/, "");
    if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1") return null;
    return customUrl.replace(/\/+$/, "");
  } catch { return null; }
}

async function tryLocalModel({ description, png, token, settings, manager, fetchImpl }) {
  if (!png || !token) return null;
  let baseUrl = loopbackBaseUrl(settings.customLocalBaseUrl);
  let apiKey = settings.customLocalApiKey || undefined;
  if (!baseUrl) {
    const customRejected = Boolean(settings.customLocalBaseUrl && !baseUrl);
    if (customRejected) return null; // never send screenshots to a non-loopback "local" endpoint
    // Hot path: use only an already-ready handle. No ensureServer() here — that starts a process and
    // can trigger a download; warm-up belongs to the manager/settings flow, not this grounding turn.
    if (!manager?.server || manager.server.state !== "ready") return null;
    baseUrl = manager.server.baseUrl;
    apiKey = manager.server.apiKey;
  }
  const dataUrl = `data:image/png;base64,${Buffer.from(png).toString("base64")}`;
  const r = await bounded(callLocalModel({
    baseUrl, apiKey, imageDataUrl: dataUrl, prompt: description,
    origW: token.contentWidth, origH: token.contentHeight, fetchImpl,
  }), 15_000, "local model grounding timeout");
  if (!r.ok) return null;
  const p = r.value?.point;
  if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return null;
  const [sx, sy] = contentToSource([p.x, p.y], token);
  const maxX = token.cropOrigin?.[0] != null ? (token.cropOrigin[0] + (token.cropSourceWidth ?? token.sourceWidth)) : (token.sourceWidth ?? sx);
  const maxY = token.cropOrigin?.[1] != null ? (token.cropOrigin[1] + (token.cropSourceHeight ?? token.sourceHeight)) : (token.sourceHeight ?? sy);
  const cx = Math.min(maxX, Math.max(0, sx)), cy = Math.min(maxY, Math.max(0, sy));
  return { point: [Math.round(cx), Math.round(cy)], markId: null };
}

/**
 * Resolve `locate_click` locally first.
 * Returns `{ point, markId, token, via, score, ms }` on success, or `{ error, code }` when cloud
 * grounding is forbidden. Returns `null` when the caller should proceed with its normal cloud fallback.
 */
export async function locateLocalFirst({ x, app, description, signal, packsFile, settings, manager = null, fetchImpl = globalThis.fetch }) {
  const t0 = Date.now();
  const cfg = { ...readPackSettings(packsFile), ...(settings || {}) };
  const mode = ["dcc-hybrid", "cloud-plan-local-perceive", "local-only"].includes(cfg.mode) ? cfg.mode : "dcc-hybrid";

  let token = null, png = null;
  const cached = typeof x?.lastToken === "function" ? x.lastToken(app) : null;
  if (cached?.marks?.length && cached.ts && Date.now() - cached.ts < 1000 && (x.lastInputAt ?? 0) <= cached.ts) {
    token = cached; // frame captured after the last input action and <1s old: reuse marks in memory
  } else if (typeof x?.observeFrame === "function") {
    const r = await bounded(x.observeFrame(app, { maxWidth: 1280, annotate: { som: true, max_marks: 200 } }), 8000, "local observe timeout");
    if (r.ok) { token = r.value?.token ?? null; png = r.value?.png ?? null; }
  } else {
    token = cached ?? null;
  }

  // SoM marks already contain both UIA and OCR labelled controls with boxes: never fire extra
  // ax("default")/screenText("default") IPC calls on every locate_click.
  const targets = marksToSourceTargets(token);
  const ranked = matchLocalText(description, targets, { frameWidth: token?.sourceWidth ?? 0, frameHeight: token?.sourceHeight ?? 0 });
  const privacy = await inspectAppPrivacy(x, app, token);
  if (ranked.hit) {
    const best = ranked.candidates[0];
    const center = best.center ?? [(best.box[0] + best.box[2]) / 2, (best.box[1] + best.box[3]) / 2];
    const point = center.map(Math.round);
    return { point, markId: best.id ?? null, token, via: `local-${best.source}`, score: ranked.score, ms: Date.now() - t0 };
  }

  if (cfg.enableLocalGrounding !== false && png && token) {
    try {
      const mgr = manager ?? await import("../modelpacks/instance.js").then((m) => m.getPackManager()).catch(() => null);
      const local = await tryLocalModel({ description, png, token, settings: cfg, manager: mgr, fetchImpl });
      if (local) return { ...local, token, via: "local-vlm", ms: Date.now() - t0 };
    } catch { /* local VLM miss falls through to policy gate */ }
  }

  if (mode === "local-only") {
    return { error: `local-only mode: "${description}" was not found on screen locally (cloud grounding disabled)`, code: "LOCAL_ONLY_MISS" };
  }
  if (privacy.blocked) {
    return { error: `privacy guard: "${description}" not found via local UIA/OCR on a sensitive window (${privacy.reason}); screenshot withheld from cloud vision`, code: "PRIVACY_WITHHELD" };
  }
  return null;
}

export { isLocalBrain };
