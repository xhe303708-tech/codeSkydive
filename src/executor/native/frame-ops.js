// Frame / screenshot operations for the native executor: legacy capture (with OCR) and the newer
// observeFrame that also returns the binding token. Mixed onto the executor prototype in native.js.
import { buildToken } from "./token-cache.js";

export const frameOps = {
  // maxWidth caps the frame's width; format "jpeg" encodes in-memory in the helper (no sips fork).
  async frame(app, opts = {}) { return (await this.observeFrame(app, opts)).png; },

  // One frame plus its on-device OCR (Apple Vision): {png, width, height, window, text} in the
  // frame's pixels, which coordinate input then takes.
  async screenText(app, { maxWidth, format, quality, window, pid, opId } = {}) {
    return this.capture(app, true, maxWidth, format, quality, { window, pid, opId });
  },

  async capture(app, ocr = false, maxWidth, format, quality, opts = {}, pidArg) {
    if (ocr && typeof ocr === "object") { opts = ocr; ocr = false; }
    if (opts != null && typeof opts !== "object") opts = { window: opts, pid: pidArg };
    const bound = {
      ...(opts?.window != null && { window: opts.window }),
      ...(opts?.pid != null && { pid: opts.pid }),
      ...(opts?.opId != null && { opId: opts.opId }),
    };
    const r = await this.op("frame", {
      app,
      ...(ocr && { ocr }),
      ...(maxWidth && { max_width: maxWidth }),
      ...(format && { format }),
      ...(quality != null && { quality }),
      ...bound,
    });
    let png = Buffer.from(r.png, "base64");
    const jpeg1 = png.length > 2 && png[0] === 0xff && png[1] === 0xd8;
    if (maxWidth && r.width > maxWidth && !jpeg1) {
      const oldW = r.width, oldH = r.height;
      png = await this.scaleDown(png, maxWidth);
      r.height = Math.round((oldH * maxWidth) / oldW);
      r.width = maxWidth;
      const k = maxWidth / oldW;
      if (r.content_width != null) r.content_width = Math.round(r.content_width * k);
      if (r.content_height != null) r.content_height = Math.round(r.content_height * k);
    }
    this.blanks.set(app, r.blank === true);
    if (r.width && r.height) this.sizes.set(app, { width: r.width, height: r.height });
    if (r.scale) this.scales.set(app, r.scale);
    if (r.window) this.windows.set(app, r.window);
    // Bind captureIds and frame tokens to THIS frame's capture_id (not only ax replies), so an
    // OCR/screenText frame's image, token and capture_id always describe the same pixels.
    const canon = this.appAliases.get(this.canonicalKey(app))?.app ?? this.found?.get(app) ?? app;
    if (r.capture_id) { this.captureIds?.set(app, r.capture_id); this.captureIds?.set(canon, r.capture_id); }
    const capToken = buildToken(r, canon, app, {});
    if (capToken?.id) this.tokens?.put(capToken);
    return { png, width: r.width, height: r.height, window: r.window, text: r.text ?? [] };
  },

  // Observe: one frame plus its binding token. `token` is null only when the helper sends no
  // capture id; cached by id, last few per canonical app.
  async observeFrame(app, opts = {}) {
    const resolved = await this.resolveApp(app, { probe: false });
    const r = await this.op("frame", {
      app: resolved.app,
      ...(opts.window != null && { window: opts.window }),
      ...(opts.pid != null && { pid: opts.pid }),
      ...(opts.maxWidth != null && { max_width: opts.maxWidth }),
      ...(opts.crop && { crop: opts.crop }),
      ...(opts.ocr && { ocr: true }),
      ...(opts.annotate && { annotate: opts.annotate }),
      ...(opts.wantSig !== false && { want_sig: true }),
      ...(opts.format && { format: opts.format }),
      ...(opts.quality != null && { quality: opts.quality }),
      ...(opts.opId != null && { opId: opts.opId }),
    });
    let png = Buffer.from(r.png, "base64");
    const jpeg2 = png.length > 2 && png[0] === 0xff && png[1] === 0xd8;
    if (opts.maxWidth && r.width > opts.maxWidth && !jpeg2) {
      const oldW = r.width, oldH = r.height;
      png = await this.scaleDown(png, opts.maxWidth);
      r.height = Math.round((oldH * opts.maxWidth) / oldW);
      r.width = opts.maxWidth;
      const k = opts.maxWidth / oldW;
      if (r.content_width != null) r.content_width = Math.round(r.content_width * k);
      if (r.content_height != null) r.content_height = Math.round(r.content_height * k);
    }
    this.blanks.set(resolved.app, r.blank === true);
    if (r.width && r.height) this.sizes.set(resolved.app, { width: r.width, height: r.height });
    if (r.scale) this.scales.set(resolved.app, r.scale);
    if (r.window) this.windows.set(resolved.app, r.window);
    if (r.capture_id) { this.captureIds?.set(app, r.capture_id); this.captureIds?.set(resolved.app, r.capture_id); }
    const token = buildToken(r, resolved.app, app, opts);
    if (token?.id) this.tokens.put(token);
    return { png, token };
  },

  // Most recent token bound to the app (canonicalized via the alias cache or found map), or null. Sync.
  lastToken(app) {
    const info = this.appAliases.get(this.canonicalKey(app));
    const foundApp = this.found?.get(app);
    return this.tokens.last(info?.app ?? foundApp ?? app);
  },
  tokenById(id) { return this.tokens.get(id); },
};
