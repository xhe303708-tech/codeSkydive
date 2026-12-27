// Migration-aware config/state path resolution shared by the Windows and macOS platform modules.
// Pure path lookup when the new path already exists or neither exists (no directories are created);
// legacy folders are reused as a safe fallback when a move is blocked by a live process.
import { copyFileSync, existsSync, mkdirSync, renameSync } from "node:fs";
import { dirname } from "node:path";

export function configPathWithLegacy(next, legacy, explicit, deps = {}) {
  const ex = deps.existsSync ?? existsSync;
  const mkdir = deps.mkdirSync ?? mkdirSync;
  const cp = deps.copyFileSync ?? copyFileSync;
  if (explicit) return explicit;
  if (ex(next)) return next;
  if (ex(legacy)) {
    try {
      mkdir(dirname(next), { recursive: true });
      cp(legacy, next);
      return next;
    } catch {
      return legacy;
    }
  }
  return next;
}

export function stateDirWithLegacy(next, legacy, deps = {}) {
  const ex = deps.existsSync ?? existsSync;
  const mv = deps.renameSync ?? renameSync;
  if (ex(next)) return next;
  if (ex(legacy)) {
    try {
      mv(legacy, next);
      return next;
    } catch {
      return legacy; // locked by another live process: share the legacy folder this run
    }
  }
  return next;
}
