// Target validation, binding construction and result metadata for explicit CUA window inputs.
// Everything here runs before the executor is called, so stale or cross-window targets never
// reach the helper.
import { CuaSnapshot } from "./snapshot.js";
import { cuaError, staleSnapshot } from "./errors.js";

export const sameId = (a, b) => a != null && b != null && String(a) === String(b);

export function normalizeWindowId(value) {
  if (value && typeof value === "object") {
    value = value.windowId ?? value.hwnd ?? value.handle ?? value.id;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (/^-?\d+$/.test(trimmed) && Number.isSafeInteger(Number(trimmed))) return Number(trimmed);
    return trimmed || null;
  }
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return value ?? null;
}

export function bindingSize(snapshot) {
  for (const pair of [
    [snapshot.width, snapshot.height],
    [snapshot.token?.width, snapshot.token?.height],
    [snapshot.token?.sourceWidth, snapshot.token?.sourceHeight],
  ]) {
    const [w, h] = pair.map(Number);
    if (Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0) return { width: w, height: h };
  }
  return null;
}

export function callOptions(win, snapshot, opts, opId) {
  const user = opts && typeof opts === "object" ? opts : {};
  const size = bindingSize(snapshot);
  return {
    ...user,
    window: win.handle,
    pid: win.pid,
    token: snapshot.token,
    tokenId: snapshot.id,
    captureId: snapshot.id,
    snapshotId: snapshot.id,
    generation: snapshot.generation,
    opId,
    ...(size ? { size } : {}),
  };
}

function pointPair(value, label) {
  if (!Array.isArray(value) || value.length !== 2 ||
      !value.every((n) => typeof n === "number" && Number.isFinite(n))) {
    throw cuaError("invalid-args", `${label} must be [x, y] in snapshot image pixels`);
  }
  return [value[0], value[1]];
}

function elementTarget(snapshot, el) {
  snapshot._assertElement(el);
  if (el.mark != null) {
    return {
      kind: "mark",
      mark: el.mark,
      target: { mark: el.mark },
      element: el,
      point: el.center ?? null,
    };
  }
  if (el.index != null) {
    return { kind: "ax", index: el.index, target: el.index, element: el, point: el.center ?? null };
  }
  throw cuaError("invalid-args", `element ${JSON.stringify(el.id ?? el.label)} has no clickable index or mark`);
}

function markTarget(snapshot, mark) {
  const el = snapshot.elements.find((e) => e.mark != null && (sameId(e.mark, mark) || sameId(e.id, mark)));
  if (!el) {
    throw staleSnapshot(`mark ${JSON.stringify(mark)} does not belong to snapshot ${snapshot.id} of window ${snapshot.window}; observe again`);
  }
  return elementTarget(snapshot, el);
}

export function resolveTarget(snapshot, raw) {
  snapshot.assertCurrent();
  if (Array.isArray(raw)) {
    const point = pointPair(raw, "target");
    return { kind: "point", target: point, point };
  }
  if (raw instanceof CuaSnapshot || raw?._isCuaSnapshot) {
    throw staleSnapshot(`snapshot ${raw?.id ?? "?"} is not a valid input target; pass one of its elements or [x, y]`);
  }
  if (raw && typeof raw === "object") {
    if (raw._snapshot || raw.snapshot) return elementTarget(snapshot, raw);
    if (Object.prototype.hasOwnProperty.call(raw, "mark")) return markTarget(snapshot, raw.mark);
    if (Object.prototype.hasOwnProperty.call(raw, "element")) {
      const inner = raw.element;
      if (inner && typeof inner === "object") {
        if (inner._snapshot || inner.snapshot) return elementTarget(snapshot, inner);
        if (inner.mark != null) return markTarget(snapshot, inner.mark);
        if (inner.index != null) {
          const match = snapshot.elements.find((e) => e.index != null && sameId(e.index, inner.index));
          if (!match) throw staleSnapshot(`element index ${inner.index} is not in snapshot ${snapshot.id} of window ${snapshot.window}`);
          return elementTarget(snapshot, match);
        }
        if (inner.id != null) return elementTarget(snapshot, snapshot.element(inner.id));
      } else {
        return elementTarget(snapshot, snapshot.element(inner));
      }
      throw cuaError("invalid-args", "element target must be a snapshot element handle or element id/label");
    }
    if (raw.x != null && raw.y != null) {
      return { kind: "point", target: pointPair([raw.x, raw.y], "target"), point: pointPair([raw.x, raw.y], "target") };
    }
  }
  if (typeof raw === "number" || typeof raw === "string") {
    return elementTarget(snapshot, snapshot.element(raw));
  }
  throw cuaError("invalid-args", "target must be a snapshot element handle, {element}, {mark}, or [x, y]");
}

export function resolvePoint(snapshot, raw, label = "target") {
  const resolved = resolveTarget(snapshot, raw);
  if (resolved.kind === "point") return resolved.point;
  if (resolved.point) return pointPair(resolved.point, label);
  throw cuaError("invalid-args", `${label} needs [x, y] or an element with a captured centre`);
}

export function scrollTarget(resolved) {
  if (resolved.kind === "point") return resolved.target;
  if (resolved.kind === "ax") return resolved.target;
  if (resolved.point) return resolved.point;
  throw cuaError("invalid-args", "scroll target needs [x, y], an AX element index, or a mark with a centre");
}

export function actionResultFrom(reply, { opId, window: win, snapshot, target }) {
  let base;
  if (reply && typeof reply === "object" && !Array.isArray(reply) && !Buffer.isBuffer(reply)) {
    base = { ...reply };
  } else {
    base = { ok: true, value: reply, result: reply };
  }
  if (base.dispatched === undefined && base.ok !== false) base.dispatched = true;
  return {
    ...base,
    opId,
    operationId: opId,
    window: win.handle,
    pid: win.pid,
    snapshotId: snapshot.id,
    captureId: snapshot.id,
    ...(target?.mark != null ? { mark: target.mark } : {}),
  };
}
