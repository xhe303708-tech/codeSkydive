// Window / element lookup operations for the native executor. Mixed onto the prototype in native.js.
export const elementOps = {
  // Main window in global screen points, or null (same shape as window.js).
  async windowFrame(app, opts = {}) {
    try {
      const r = await this.op("window", {
        app,
        ...(opts?.window != null && { window: opts.window }),
        ...(opts?.pid != null && { pid: opts.pid }),
      }, 5000);
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    } catch {
      return null;
    }
  },

  // Centre of an element in global screen points: `want` is an AX index, {index}, or a parsed AX
  // line ({id, text, label}, axframe.js parseAxLine). Null when the helper cannot find it.
  async elementCentre(app, want, opts = {}) {
    const index = typeof want === "number" ? want : want?.index;
    const args = Number.isInteger(index) ? { app, index } : { app, want: { id: want?.id, text: want?.text } };
    if (opts?.window != null) args.window = opts.window;
    if (opts?.pid != null) args.pid = opts.pid;
    if (args.want && !args.want.id && !args.want.text) return null;
    try {
      const r = await this.op("element", args, 3000);
      return { point: [r.x, r.y], label: want?.label ?? r.label };
    } catch {
      return null;
    }
  },

  // Read an element's live label by exact or prefix match, falling back to the last AX dump's index.
  async elementLabel(app, text) {
    try {
      const r = await this.op("element", { app, want: { text } }, 3000);
      if (r.label && r.label !== text) return r.label;
    } catch { /* not found by its label */ }
    if (!this.dumps.has(app)) await this.ax(app).catch(() => null);
    const keys = [`Description: ${text}`, `Value: ${text}`];
    const line = (this.dumps.get(app) ?? "").split("\n").find((l) => keys.some((k) => l.includes(k)));
    const index = Number(line?.trim().split(" ")[0]);
    if (!Number.isInteger(index)) return null;
    try { return (await this.op("element", { app, index }, 3000)).label ?? null; } catch { return null; }
  },

  // Click the centre of the element whose id or text contains `text` (no tree dump).
  async clickText(app, text) {
    const c = await this.elementCentre(app, { text });
    if (!c) throw new Error(`no element "${text}" in ${app}`);
    return this.clickPoint(app, c.point);
  },

  // clickPoint: global screen points; the window's own point size is the coordinate space.
  async clickPoint(app, point) {
    const w = await this.op("window", { app }, 5000);
    await this.op("click", { app, target: [point[0] - w.x, point[1] - w.y], window: w.windowId, size: { width: w.width, height: w.height } });
    return "ok";
  },

  async dragPoints(app, from, to, { modifiers } = {}) {
    const w = await this.op("window", { app }, 5000);
    const rel = (p) => [p[0] - w.x, p[1] - w.y];
    await this.op("drag", { app, from: rel(from), to: rel(to), window: w.windowId, size: { width: w.width, height: w.height }, ...(modifiers && { modifiers }) });
    return "ok";
  },
};
