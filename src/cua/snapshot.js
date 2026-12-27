// One immutable observation of one explicit top-level window. Elements are handles into the
// snapshot that produced them, so a later observation makes every old handle stale before any
// executor request is sent.
import { parseAxLine } from "../executor/axframe.js";
import { cuaError, staleSnapshot } from "./errors.js";

const sameId = (a, b) => a != null && b != null && String(a) === String(b);

function centreOf(centre, bbox) {
  if (Array.isArray(centre) && centre.length >= 2 && centre.slice(0, 2).every(Number.isFinite)) {
    return [Number(centre[0]), Number(centre[1])];
  }
  if (Array.isArray(bbox) && bbox.length >= 4 && bbox.slice(0, 4).every(Number.isFinite)) {
    return [Number(bbox[0]) + Number(bbox[2]) / 2, Number(bbox[1]) + Number(bbox[3]) / 2];
  }
  return null;
}

export function parseAxElements(text) {
  const out = [];
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+\S/.exec(line);
    if (!m) continue;
    const index = Number(m[1]);
    const parsed = parseAxLine(line);
    const role = line.replace(/^\s*\d+\s+/, "").split(/\s+/)[0]?.toLowerCase() ?? null;
    out.push({ index, id: parsed.id ?? String(index), role, text: parsed.text, label: parsed.label ?? parsed.text ?? String(index), raw: line });
  }
  return out;
}

function markElements(snapshot, marks) {
  return marks.map((mark, i) => {
    const markId = mark.id ?? mark.mark ?? i + 1;
    const label = mark.label ?? mark.name ?? mark.text ?? mark.control_type ?? String(markId);
    return {
      kind: "mark",
      id: mark.id ?? mark.mark ?? markId,
      mark: markId,
      label,
      name: mark.name ?? label,
      text: mark.text ?? label,
      role: mark.control_type ?? mark.role ?? null,
      bbox: Array.isArray(mark.bbox) ? mark.bbox : null,
      center: centreOf(mark.center, mark.bbox),
      source: mark.source ?? null,
      window: snapshot.window,
      pid: snapshot.pid,
      generation: snapshot.generation,
      snapshotId: snapshot.id,
      opId: snapshot.opId,
      snapshot,
      _snapshot: snapshot,
      application: snapshot.application,
    };
  });
}

function axElements(snapshot, parsed) {
  return parsed.map((el) => ({
    kind: "ax",
    id: el.id,
    index: el.index,
    label: el.label,
    name: el.label,
    text: el.text ?? el.label,
    role: el.role,
    raw: el.raw,
    window: snapshot.window,
    pid: snapshot.pid,
    generation: snapshot.generation,
    snapshotId: snapshot.id,
    opId: snapshot.opId,
    snapshot,
    _snapshot: snapshot,
    application: snapshot.application,
  }));
}

export class CuaSnapshot {
  constructor({
    id, captureId, window, windowHandle, generation, token, image, text,
    elements, application, opId, state, width, height,
  }) {
    this._isCuaSnapshot = true;
    this.id = id;
    this.captureId = captureId ?? id;
    this.window = window;
    this.windowId = window;
    this.hwnd = window;
    this.handle = window;
    this.windowHandle = windowHandle ?? null;
    this.generation = generation;
    this.token = token;
    this.image = image ?? null;
    this.png = this.image;
    this.text = text ?? "";
    this.application = application;
    this.app = application;
    this.pid = application?.pid ?? null;
    this.width = width ?? token?.width ?? null;
    this.height = height ?? token?.height ?? null;
    this.marks = Array.isArray(token?.marks) ? token.marks : [];
    this.opId = opId;
    this.createdAt = Date.now();
    this._state = state;
    this.elements = elements ?? (
      this.marks.length ? markElements(this, this.marks) : axElements(this, parseAxElements(this.text))
    );
  }

  get isCurrent() { return !!this._state && this._state.current === this; }
  get current() { return this.isCurrent; }

  assertCurrent() {
    if (!this.isCurrent) {
      throw staleSnapshot(`snapshot ${this.id} of window ${this.window} is stale; observe again`);
    }
    return this;
  }

  _assertElement(el) {
    this.assertCurrent();
    if (!el || typeof el !== "object" || el._snapshot !== this || el.snapshot !== this ||
        !sameId(el.snapshotId, this.id) || !sameId(el.window, this.window) || !sameId(el.generation, this.generation)) {
      throw staleSnapshot(`element does not belong to the current snapshot ${this.id} of window ${this.window}`);
    }
    return el;
  }

  element(idOrLabel) {
    this.assertCurrent();
    if (idOrLabel && typeof idOrLabel === "object") {
      if (idOrLabel._snapshot || idOrLabel.snapshot) return this._assertElement(idOrLabel);
      throw staleSnapshot(`target element object does not belong to snapshot ${this.id} of window ${this.window}`);
    }
    if (typeof idOrLabel === "number" ||
        (typeof idOrLabel === "string" && /^-?\d+$/.test(idOrLabel.trim()))) {
      const n = Number(idOrLabel);
      const byMark = this.elements.find((e) => e.mark != null && sameId(e.mark, n));
      if (byMark) return byMark;
      const byIndex = this.elements.find((e) => e.index != null && sameId(e.index, n));
      if (byIndex) return byIndex;
    }
    const s = String(idOrLabel);
    const fields = ["id", "label", "name", "text"];
    let hit = this.elements.find((e) => fields.some((k) => e[k] != null && String(e[k]) === s));
    if (!hit) {
      const lower = s.toLowerCase();
      hit = this.elements.find((e) => fields.some((k) => e[k] != null && String(e[k]).toLowerCase() === lower));
    }
    if (!hit) {
      throw cuaError("element-not-found",
        `element ${JSON.stringify(idOrLabel)} is not in snapshot ${this.id} of window ${this.window}; observe again`);
    }
    return hit;
  }
}
