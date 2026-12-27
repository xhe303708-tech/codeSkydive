// Persistent on-screen guidance annotations (codeSkydive's counterpart to Skydive's DesktopDrawingOverlay):
// a persistent pointer arrow, a floating note card, or drawn shapes/paths that stay on screen until the
// user clears them by voice ("clear it" / "清除屏幕上的标记"), a clear_annotations tool, or clicking the X
// that appears at an annotation's upper-left corner when hovered. Stored on the shared service runtime
// (`rt`) and broadcast to HUDs over SSE (`type: "annotation"`) plus a snapshot endpoint so annotations
// survive SSE reconnects and app restarts of the HUD window.
import { randomUUID } from "node:crypto";
import { platform } from "../platform/index.js";
import { shapeStrokes } from "../point/mark.js";

export const ANNOTATION_KINDS = ["pointer", "note", "ellipse", "ring", "box", "arrow", "underline", "cross", "check", "freehand"];
export const MAX_ANNOTATIONS = 40;
const KIND_ALIASES = { circle: "ring", oval: "ellipse", rect: "box", rectangle: "box", text: "note", label: "note", highlight: "ring", cursor: "pointer" };

export const ANNOTATE_HELP =
  "Put a persistent guidance item on the user's screen: a pointer arrow at a spot, a floating text note, or a drawn shape/path. " +
  "Unlike mark_screen (a temporary red pen circle that fades by itself), an annotation stays on screen until the user clicks its X or clears it (by voice like 'clear it' / '清除标记', or clear_annotations). " +
  "Use kind 'pointer' (+ optional label) for 'show me where...' / '指给我看...' guidance without clicking the target yourself; kind 'note' with text for instructions next to the target; " +
  "shapes (ring, ellipse, box, arrow, underline, cross, check, freehand with strokes) to outline or trace a UI region. Pass several calls to show a sequence of numbered/labeled pointers.";

export const ANNOTATE_PROPERTIES = {
  kind: { type: "string", enum: ANNOTATION_KINDS, description: "pointer (arrow glyph pointing at the spot), note (text card; needs text), ellipse, ring, box, arrow, underline, cross, check, or freehand (strokes)" },
  x: { type: "number", description: "Screen x in global screen coordinates, as in [Pointer] or [Point shots]; omit for where the user is pointing" },
  y: { type: "number", description: "Screen y in global screen coordinates; omit for where the user is pointing" },
  text: { type: "string", description: "Note body text (required for kind 'note') or caption on other kinds, in the user's language" },
  label: { type: "string", description: "Short caption shown with a pointer/shape or title of a note (e.g. '1. 点击这里')" },
  size: { type: "number", description: "Radius / half-size of the shape in screen units (default 64, 16-400)" },
  strokes: { type: "array", items: { type: "array", items: { type: "array", items: { type: "number" } } }, description: "For freehand (or extra lines): polylines [[[x, y], ...], ...] in screen coordinates, or offsets from the spot when relative is true" },
  relative: { type: "boolean", description: "strokes are offsets from the spot (x, y) rather than absolute screen coordinates" },
  id: { type: "string", description: "Optional existing annotation id to move/update in place" },
};

export const CLEAR_HELP =
  "Clear persistent on-screen guidance annotations (pointers, notes, shapes, drawings) that codeSkydive put on the screen. " +
  "Leave id out to clear all of them (the user's 'clear it' / '清除屏幕上的标记' command); pass id to remove one.";

export const CLEAR_PROPERTIES = {
  id: { type: "string", description: "Id of one annotation to remove; omit to clear all annotations" },
};

const CLEAR_PATTERN = new RegExp([
  "^\\s*(?:",
  "clear\\s+(?:it|them|that|those|this|these|the\\s+marks?|the\\s+annotations?|the\\s+drawings?|the\\s+notes?|the\\s+arrows?|my\\s+screen|the\\s+screen(?:\\s+markings)?)",
  "|remove\\s+(?:it|them|those|all\\s+)?(?:the\\s+|those\\s+|all\\s+)?(?:marks?|annotations?|drawings?|notes|arrows|pointers)",
  "|erase\\s+(?:it|them|that|the\\s+(?:marks?|drawings?|annotations?))",
  "|清除(?:一下)?(?:屏幕(?:上)?(?:的)?)?(?:所有|全部|这些|那些)?(?:标记|批注|标注|画圈|圆圈|箭头|便签|笔迹|批注和便签|标记和便签|画的东西)",
  "|把(?:屏幕(?:上)?(?:的)?)?(?:所有|全部|这些|那些)?(?:标记|批注|标注|圈|圆圈|箭头|便签|画的东西|画的)(?:都)?(?:擦掉|抹掉|清除|删掉|去掉|清了)",
  "|(?:擦掉|抹掉|去掉|清除)(?:屏幕(?:上)?(?:的)?)?(?:标记|批注|画圈|圆圈)",
  ")[。.!！\\s]*$",
].join(""), "i");

const CLEAR_FORBID = /(表格|单元格|文件|文档|聊天|消息记录|邮件|文件夹|代码|公式|cell\b|sheet\b|file\b|document\b|email\b|inbox\b)/i;

export function isClearAnnotationsIntent(text) {
  if (typeof text !== "string" || !text.trim() || text.length > 60) return false;
  if (CLEAR_FORBID.test(text)) return false;
  return CLEAR_PATTERN.test(text);
}

const ANNOTATE_RE = /指给我|指引我|教我在哪|在哪里点|在哪点|位置指|标注一下|画个重点|标出|框出|圈出重点|show me where|show me how to|point to the|mark the (?:button|area|spot|location)|guide me/i;
export const wantsAnnotate = (messages) => Array.isArray(messages) && messages.some((m) => m?.role === "user" && typeof m.content === "string" && ANNOTATE_RE.test(m.content));

const CLEAR_ANYWHERE_RE = /(清除|擦掉|抹掉|去掉).{0,8}(标记|批注|标注|画圈|圆圈|箭头|便签)|把.{0,12}(标记|批注|标注|画圈|圆圈|箭头|便签).{0,5}(擦|抹|清|删|去)|\b(clear|erase|remove)\b.{0,24}\b(marks?|annotations?|drawings?|arrows)\b|\bclear\s+(it|them|that)\b/i;
export const wantsClearAnnotations = (messages) => Array.isArray(messages) && messages.some((m) => m?.role === "user" && typeof m.content === "string" && !CLEAR_FORBID.test(m.content) && CLEAR_ANYWHERE_RE.test(m.content));

const num = (v) => {
  if (typeof v === "number") return Number.isFinite(v) ? v : NaN;
  if (typeof v === "string" && v.trim() !== "") return Number(v);
  return NaN;
};

export function cleanScreenStrokes(strokes, { maxStrokes = 8, maxPoints = 96 } = {}) {
  if (!Array.isArray(strokes)) return [];
  const out = [];
  for (const s of strokes.slice(0, maxStrokes)) {
    if (!Array.isArray(s)) continue;
    const pts = [];
    for (const p of s) {
      if (!Array.isArray(p) || p.length < 2) continue;
      const x = num(p[0]), y = num(p[1]);
      if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 32768 || Math.abs(y) > 32768) continue;
      pts.push([Math.round(x), Math.round(y)]);
      if (pts.length >= maxPoints) break;
    }
    if (pts.length >= 2) out.push(pts);
  }
  return out;
}

const offsetStrokes = (strokes, x, y) => strokes.map((s) => s.map(([px, py]) => [Math.round(x + px), Math.round(y + py)]));

export function buildAnnotation(args = {}, spot, os = platform.name) {
  let kind = String(args.kind ?? args.shape ?? "ring").trim().toLowerCase();
  kind = KIND_ALIASES[kind] ?? kind;
  if (!ANNOTATION_KINDS.includes(kind)) return { error: `error: unknown kind "${kind}" (use ${ANNOTATION_KINDS.join(", ")})` };
  if (!spot) return { error: "error: no screen spot given (pass x and y, or point at the target first)" };
  const x = Math.round(spot[0]), y = Math.round(spot[1]);
  if (Math.abs(x) > 32768 || Math.abs(y) > 32768) return { error: "error: x/y must be plausible screen coordinates" };
  const rawText = typeof args.text === "string" ? args.text.trim() : "";
  const rawLabel = typeof args.label === "string" ? args.label.trim() : "";
  const text = kind === "note" ? (rawText || rawLabel) : rawText;
  const label = kind === "note" ? rawLabel : (rawLabel || rawText);
  if (kind === "note" && !text) return { error: "error: kind 'note' needs non-empty text (or label)" };
  const rawSize = num(args.size);
  const size = Number.isFinite(rawSize) ? Math.max(16, Math.min(400, Math.round(rawSize))) : (os === "win32" ? 64 : 46);

  let strokes = [];
  if (kind === "freehand") {
    strokes = cleanScreenStrokes(args.strokes);
    if (args.relative) strokes = offsetStrokes(strokes, x, y);
  } else if (["box", "arrow", "underline", "cross", "check"].includes(kind)) {
    strokes = shapeStrokes(kind, x, y, size, [], false);
    if (Array.isArray(args.strokes) && args.strokes.length) {
      const extra = cleanScreenStrokes(args.strokes);
      strokes.push(...(args.relative ? offsetStrokes(extra, x, y) : extra));
    }
  } else if (Array.isArray(args.strokes) && args.strokes.length) {
    const extra = cleanScreenStrokes(args.strokes);
    strokes = args.relative ? offsetStrokes(extra, x, y) : extra;
  }
  const noteCap = (s, n) => s.replace(/\s+/g, " ").trim().slice(0, n);
  return {
    item: {
      kind, x, y, size,
      label: noteCap(label, 160),
      text: noteCap(text, kind === "note" ? 400 : 160),
      strokes,
    },
  };
}

export class AnnotationStore {
  constructor({ emit = null, points = null, os = platform.name } = {}) {
    this.items = new Map();
    this.seq = 0;
    this.emit = emit || (() => {});
    this.points = points;
    this.os = os;
  }

  publish(payload) {
    try { this.emit({ type: "annotation", ...payload }); } catch { /* cosmetic overlay never throws */ }
  }

  async resolveSpot(args, context) {
    const x = num(args.x), y = num(args.y);
    if (Number.isFinite(x) && Number.isFinite(y)) return [x, y];
    const m = context?.point?.marks?.[0];
    if (m && Number.isFinite(num(m.x)) && Number.isFinite(num(m.y))) return [num(m.x), num(m.y)];
    if (context?.point && Number.isFinite(num(context.point.x)) && Number.isFinite(num(context.point.y))) return [num(context.point.x), num(context.point.y)];
    try {
      if (typeof this.points?.pointer === "function") {
        const p = await this.points.pointer();
        if (p?.point) return [p.point[0], p.point[1]];
      }
    } catch { /* pointer helper optional */ }
    return null;
  }

  async add(args = {}, { context = null } = {}) {
    const spot = await this.resolveSpot(args, context);
    const built = buildAnnotation(args, spot, this.os);
    if (built.error) return built;
    let id = args.id != null && String(args.id).trim() ? String(args.id).trim().slice(0, 64) : "";
    if (!id || (this.items.size >= MAX_ANNOTATIONS && !this.items.has(id))) {
      do { id = `ann-${++this.seq}`; } while (this.items.has(id));
    }
    const item = { id, ...built.item };
    if (this.items.size >= MAX_ANNOTATIONS && !this.items.has(id)) {
      const oldest = this.items.keys().next().value;
      this.items.delete(oldest);
      this.publish({ op: "remove", id: oldest });
    }
    this.items.set(id, item);
    this.publish({ op: "upsert", item });
    return { item };
  }

  clear(id = null) {
    if (id != null && id !== "") {
      const key = String(id);
      if (!this.items.delete(key)) return 0;
      this.publish({ op: "remove", id: key });
      return 1;
    }
    const n = this.items.size;
    this.items.clear();
    this.publish({ op: "clear" });
    return n;
  }

  list() { return [...this.items.values()]; }
}

const stores = new WeakMap();

export function getAnnotations(rt, { points, os } = {}) {
  if (!rt || typeof rt !== "object") return new AnnotationStore({ points, os });
  if (!stores.has(rt)) {
    stores.set(rt, new AnnotationStore({
      emit: (ev) => rt.onStep?.(ev),
      points: points ?? rt.points ?? null,
      os: os ?? rt.os ?? platform.name,
    }));
  }
  return stores.get(rt);
}

export async function annotateScreen({ args = {}, context = null, rt = null, points = null } = {}) {
  const r = await getAnnotations(rt, { points }).add(args, { context });
  if (r.error) return r.error;
  const it = r.item;
  return `ok: persistent ${it.kind} "${it.label || it.text || "guidance"}" (id ${it.id}) is on screen at (${it.x}, ${it.y}) and stays until the user clicks its X or clears it (voice "clear it" / clear_annotations). Do not click it yourself or repeat-annotate it.`;
}

export async function clearAnnotationsTool({ args = {}, rt = null } = {}) {
  const n = getAnnotations(rt).clear(args?.id != null && args.id !== "" ? String(args.id) : null);
  return n > 0 ? `ok: cleared ${n} persistent annotation(s) from the screen` : "ok: there were no persistent annotations on screen (nothing left to clear)";
}

// Zero-model clear command ("clear it" / "清除屏幕上的标记"): removes them at once and emits a
// standard final SSE event for this run_id so the command bar closes its run cleanly.
export function startAnnotationClearRun(runs, instruction, context = null) {
  if (!isClearAnnotationsIntent(instruction)) return null;
  const zh = /[一-鿿]/.test(instruction);
  const removed = getAnnotations(runs.rt).clear(null);
  const id = randomUUID();
  const t0 = Date.now();
  const thread = runs.threads?.current ?? null;
  const threadId = thread?.id ?? "main";
  const answer = removed > 0
    ? (zh ? `已清除屏幕上的 ${removed} 处标记/便签。` : `Cleared ${removed} annotation${removed === 1 ? "" : "s"} from the screen.`)
    : (zh ? "屏幕上的标记已经清干净了。" : "The screen is already clear of annotations.");
  const run = {
    id, instruction, context, threadId, result: { ok: true, text: answer, state: "done", turns: 0, tool_calls: 0, ms: Date.now() - t0 },
    said: [instruction], ctl: new AbortController(), closed: null,
    stop() { this.ctl.abort(); }, release() {},
  };
  run.closed = Promise.resolve(run.result);
  runs.runs?.set(id, run);
  if (thread?.localNotes && Array.isArray(thread.localNotes)) thread.localNotes.push(`${instruction} -> handled without the model (cleared ${removed} persistent annotations)`);
  setTimeout(() => {
    runs.publish({ type: "status", run_id: id, state: "done" });
    runs.publish({ type: "final", run_id: id, ok: true, text: answer, turns: 0, tool_calls: 0, ms: Date.now() - t0, thread_id: threadId });
  }, 25);
  return run;
}
