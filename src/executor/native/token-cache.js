// Snapshot tokens built from a native `frame` reply. One token describes the exact frame the
// model saw, so a click binds its source size and window instead of a stale mutable last-size.
// Cached by `id` (capture_id), with the last few per canonical app; bounded to keep memory flat.
const MAX_PER_APP = 8;
const MAX_GLOBAL = 64;

// Maps a frame reply to the camelCase token consumed by coords.js / Lane 4. Missing legacy
// helper fields degrade to nulls/zeros instead of throwing.
export function buildToken(reply, canonicalApp, requestedApp, opts = {}) {
  if (!reply) return null;
  const sourceWidth = reply.source_width ?? reply.width ?? null;
  const sourceHeight = reply.source_height ?? reply.height ?? null;
  const cropOrigin = reply.crop_origin ?? [0, 0];
  return {
    id: reply.capture_id ?? null,
    app: canonicalApp,
    requestedApp: requestedApp ?? null,
    window: reply.window ?? null,
    hwnd: reply.window?.id ?? reply.hwnd ?? null,
    width: reply.width ?? null,
    height: reply.height ?? null,
    contentWidth: reply.content_width ?? reply.width ?? null,
    contentHeight: reply.content_height ?? reply.height ?? null,
    contentOffset: reply.content_offset ?? [0, 0],
    sourceWidth,
    sourceHeight,
    cropOrigin,
    cropSourceWidth: reply.crop_width ?? opts.crop?.[2] ?? sourceWidth,
    cropSourceHeight: reply.crop_height ?? opts.crop?.[3] ?? sourceHeight,
    // Frame reply's dpi * content/source ratio, used to map frame-target pixels to CDP CSS px.
    scale: reply.scale ?? null,
    marks: reply.marks || [],
    sig: reply.sig || null,
    ts: Date.now(),
  };
}

export class TokenCache {
  constructor() {
    this.byId = new Map(); // capture_id -> token
    this.byApp = new Map(); // canonical app -> tokens (newest last)
    this.order = []; // eviction order of ids
  }

  put(token) {
    if (!token || !token.id) return;
    this.byId.set(token.id, token);
    // Same lowercase-trimmed key as `last(app)`: mixed-case canonical names resolve case-insensitively.
    const app = String(token.app ?? token.requestedApp ?? "").trim().toLowerCase();
    const list = this.byApp.get(app) ?? [];
    const idx = list.findIndex((t) => t.id === token.id);
    if (idx >= 0) list.splice(idx, 1);
    list.push(token);
    while (list.length > MAX_PER_APP) list.shift();
    this.byApp.set(app, list);
    if (!this.order.includes(token.id)) this.order.push(token.id);
    while (this.order.length > MAX_GLOBAL) {
      const old = this.order.shift();
      this.byId.delete(old);
      for (const [a, l] of this.byApp) {
        const i = l.findIndex((t) => t.id === old);
        if (i >= 0) l.splice(i, 1);
      }
    }
  }

  get(id) { return this.byId.get(id) ?? null; }

  last(app) {
    const list = this.byApp.get(String(app ?? "").trim().toLowerCase());
    return list?.at(-1) ?? null;
  }

  clear() { this.byId.clear(); this.byApp.clear(); this.order = []; }
}
