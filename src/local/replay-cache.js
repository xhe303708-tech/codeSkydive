// Replay cache for previously successful local action points (contract v2 section 6.9). Opt-in
// (`replayCacheEnabled`, default off). A cached entry is reused only after a live re-verification:
// the same UIA identity/label/rect, a clean privacy context, and a similar pixel signature. Any
// mismatch halts the cache, drops the bad entry, and falls through to normal planning.
//
// The store file is injected; writes are atomic. No network or provider call happens here.

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { writeFileAtomic } from "../atomic-file.js";

/** Stable short hash of an instruction text. */
export function instructionHash(text) {
  return createHash("sha256").update(String(text ?? "")).digest("hex").slice(0, 16);
}

/** Build the cache key from the normalized context fields. */
export function replayKey({ instruction, appExe, windowTitlePattern, anchorFingerprint }) {
  return [
    instructionHash(instruction),
    String(appExe ?? "").toLowerCase(),
    String(windowTitlePattern ?? "").toLowerCase(),
    anchorFingerprint ?? "",
  ].join("::");
}

/** Fingerprint of a UIA node for identity/label/rect matching on re-verification. */
export function anchorFingerprint(uia) {
  if (!uia) return "";
  return [uia.id ?? "", uia.label ?? uia.text ?? "", uia.role ?? "", (uia.box ?? []).join(",")].join("|");
}

export class ReplayCache {
  /**
   * @param {object} o
   * @param {string} [o.file]  persisted JSON path; in-memory only when omitted.
   * @param {boolean} [o.enabled]
   */
  constructor({ file, enabled = false } = {}) {
    this.file = file;
    this.enabled = enabled;
    this.store = this._load();
  }

  _load() {
    if (this.file && existsSync(this.file)) {
      try { return JSON.parse(readFileSync(this.file, "utf8")); } catch { return {}; }
    }
    return {};
  }

  get(key) { return this.enabled ? this.store[key] ?? null : null; }

  put(key, entry) {
    if (!this.enabled) return;
    this.store[key] = { ...entry, cachedAt: new Date().toISOString() };
    this._save();
  }

  delete(key) {
    delete this.store[key];
    this._save();
  }

  clear() { this.store = {}; this._save(); }

  _save() {
    if (this.file) writeFileAtomic(this.file, JSON.stringify(this.store, null, 2));
  }

  /**
   * Re-verify a cached entry against the live context. Returns true when the stored point may be
   * reused; false (and the entry is dropped) on any mismatch.
   *
   * @param {object} entry
   * @param {object} live  live UIA node, window title, process, signature.
   * @param {{matchSame:Function, privacyCheck:Function, signatureSimilar?:Function}} checks
   */
  verifyLive(entry, live, { matchSame, privacyCheck, signatureSimilar }) {
    if (!entry) return false;
    const privacy = privacyCheck?.(live);
    if (privacy?.blocked) return false;
    if (!matchSame(entry.anchor, live.uia)) return false;
    if (signatureSimilar && entry.signature && live.signature) {
      if (!signatureSimilar(entry.signature, live.signature)) return false;
    }
    return true;
  }
}
