// Typed errors shared by the explicit CUA app/window objects. `code` and `name` both carry
// the stable machine-readable token so callers can switch on either field.
export function cuaError(code, message) {
  const err = new Error(message);
  err.code = code;
  err.name = code;
  return err;
}

export function staleSnapshot(message = "snapshot is no longer current; observe again") {
  return cuaError("stale-snapshot", `stale-snapshot: ${message}`);
}

export function windowError(message) {
  return cuaError("window-not-found", `window-not-found: ${message}`);
}

