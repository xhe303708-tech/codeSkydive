// Mutable state shared by the MCP tool dispatcher and the built-in agent: the newest AX tree per
// app, the screenshot width each app last asked for, the last shift, the HUD step sink and the
// test grant overrides. Extracted from Runtime so the dispatcher itself holds no mutable state.
export class ToolState {
  /**
   * @param {object} [deps]
   * @param {((event: object) => void) | null} [deps.onStep]
   * @param {any} [deps.grantDeps]
   */
  constructor({ onStep = null, grantDeps } = {}) {
    this.latest = new Map(); // app -> newest AX text, for naming element targets in MCP step events
    this.widths = new Map(); // app -> screenshot width last asked for (keepWidth)
    this.lastShift = null; // {app, step, at, client} of the last successful shift
    this.onStep = onStep; // optional sink wired by RunManager to publish direct MCP steps to /events
    this.grantDeps = grantDeps; // optional overrides for checkAppGrant (tests)
  }

  // A screenshot keeps the max_width last asked for its app until another one is given, so a later
  // screenshot (an act's, or one taken when a step fails) never changes the coordinate space a model
  // is designing in: a drawing planned on a 1000 px screenshot was once mapped onto a 2034 px frame.
  keepWidth(name, args) {
    if ((name !== "observe" && name !== "act") || !args?.app) return args;
    if (args.max_width) { this.widths.set(args.app, args.max_width); return args; }
    const w = this.widths.get(args.app) ?? (args.compact === true ? 1280 : null);
    if (!w) return args;
    this.widths.set(args.app, w);
    return { ...args, max_width: w };
  }
}
