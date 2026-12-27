// Dispatch and policy for the MCP surface: authorization, lane selection, observe/act execution
// and result formatting. One Runtime serves every connected agent. Requests on different apps run
// at the same time when the executor allows it (lanes.js), and so do pointer-only plans on one app
// (two agents dragging in one window), so several agents and their cursors work side by side. A
// request that types, presses keys or names AX element indices has its app to itself. A foreground
// request (draw with the real mouse, an app brought to the front) runs alone, and also holds the
// host-wide desk (desk.js) against other processes. Each request ends by dropping that app's
// bindings, so no capture stream outlives a request.
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { ListToolsRequestSchema, CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { imageSize } from "./vision/grounding.js";
import { agentName, resolveStep } from "./step.js";
import { observeApp } from "./screentext.js";
import { SHEET_STEPS } from "./sheetwrite.js";
import { needsFront } from "./keyguard.js";
import { formatObserveResult, formatActResult, formatErrorResult } from "./mcp-output.js";
import { checkAppGrant, appNotAllowedResult } from "./tokens.js";
import { mcpBrowserRefusal } from "./executor/mcp-browser.js";
import { TOOLS } from "./mcp-tools.js";
import { VERSION } from "./version.js";
import { runWithConnection } from "./executor/connection-context.js";

export class ToolDispatcher {
  /**
   * @param {object} deps
   * @param {any} deps.cfg
   * @param {(message: string) => void} deps.log
   * @param {any} deps.engine
   * @param {import("./action-scheduler.js").ActionScheduler} deps.scheduler
   * @param {import("./tool-state.js").ToolState} deps.state
   * @param {any} [deps.usage]
   * @param {{handles(name: string): boolean, call: Function} | null} [deps.discovery]
   */
  constructor({ cfg, log, engine, scheduler, state, usage = null, discovery = null }) {
    this.cfg = cfg;
    this.log = log;
    this.engine = engine;
    this.scheduler = scheduler;
    this.state = state;
    this.usage = usage;
    this.discovery = discovery;
  }

  // hooks ({signal, onStep}) reach the plan engine: delegated runs (agent/delegate.js) use them
  // to interrupt an act and to show its steps on the HUD.
  // hooks.owner (default the client's name) is the agent session that owns element indices it read;
  // hooks.queued (the MCP request's signal) drops the call while it waits for its lane.
  async call(name, args = {}, client = "unknown", options = {}) {
    const { owner, queued = null, grant = null, ...hooks } = options;
    const who = owner ?? `client:${client}`;
    return runWithConnection(who, () => this.dispatch(name, args, client, { owner, queued, grant, ...hooks }, who));
  }

  async dispatch(name, args = {}, client = "unknown", { owner, queued = null, grant = null, ...hooks } = {}, who) {
    const t0 = Date.now();
    if (this.discovery?.handles(name)) {
      const result = await this.discovery.call(name, args, client, { owner, queued, grant, ...hooks });
      this.log(`${client} ${name} ${args?.action_id ?? args?.app ?? args?.query ?? ""} ok=${!result.isError} ${Date.now() - t0}ms`.trim());
      return result;
    }
    // Per-client token grant check runs before lane acquisition, desk locks or executor calls.
    if (grant && (name === "observe" || name === "act")) {
      const check = await checkAppGrant(grant, args?.app, this.state.grantDeps);
      if (!check.allowed) {
        this.log(`${client} ${name} ${args?.app} denied=${check.code} token=${grant.id}`);
        this.usage?.action({ tool: name, app: args?.app, steps: args?.steps, ok: false, error: check.message, at: t0, ms: Date.now() - t0, client });
        return appNotAllowedResult(check);
      }
    }
    // External MCP clients act in a browser only after the user's one-time grant (executor/mcp-browser.js).
    const noBrowser = name === "act" ? mcpBrowserRefusal(client, args?.app) : null;
    if (noBrowser) { this.log(`${client} act ${args?.app} denied=${noBrowser.code}`); return appNotAllowedResult(noBrowser); }
    args = this.state.keepWidth(name, args);
    const lane = laneOf(name, args);
    const label = `${client} ${name}${lane.app ? ` ${lane.app}` : ""}${lane.exclusive ? " (foreground)" : ""}`;
    // The usage log (docs/usage-log.md) gets kinds and codes only; record.js drops every text.
    const used = (o) => this.usage?.action({ tool: name, app: args?.app, steps: args?.steps, ...o, at: t0, ms: Date.now() - t0, client });
    try {
      const mode = this.cfg.mcpOutputMode ?? "compatible";
      const result = await this.scheduler.run(async () => {
        if (name === "observe") {
          const { ax, text, png, capture_id } = await observeApp(this.engine.x, args);
          if (args.app && ax) this.state.latest.set(args.app, ax);
          used({ ok: true });
          const extras = png ? [sizeNote(png), image(png)] : [];
          return formatObserveResult({ app: args.app, text, png, shot: png ? imageSize(png) : null, capture_id, mode, extras });
        }
        if (name === "act") {
          const effective = hooks.onStep || !this.state.onStep ? hooks : {
            ...hooks,
            onStep: async (s) => {
              const ev = await resolveStep(this.engine.x, this.state.latest.get(s.app), s);
              this.state.onStep({ ...ev, source: "mcp", agent: agentName(client), agent_id: `mcp:${client}`, t: Date.now() });
            },
          };
          const { image: img, ...rest } = await this.engine.plan(args, effective);
          used({ ok: rest.ok, failed: rest.failed });
          if (args.app && rest.state && (!args.state || args.state === "full")) this.state.latest.set(args.app, rest.state);
          const shift = rest.ok && args.steps?.findLast?.((s) => s && "shift" in s);
          if (shift) this.state.lastShift = { app: args.app, step: shift, at: Date.now(), client };
          const extras = img ? [sizeNote(img), image(img)] : [];
          return formatActResult({ app: args.app, rest, mode, extras });
        }
        throw new Error(`unknown tool ${name}`);
      }, { ...lane, label, signal: queued, owner: who });
      this.log(`${client} ${name} ${args.app} ok=${!result.isError} ${Date.now() - t0}ms owner=${who.slice(0, 20)}`);
      return result;
    } catch (e) {
      this.log(`${client} ${name} error ${e.message}`);
      used({ ok: false, error: e.message });
      return formatErrorResult({ name, app: args?.app, error: e });
    }
  }

  // A fresh MCP Server bound to this tool dispatcher (one per stdio process or HTTP request).
  // `clientHint` carries the HTTP client name recovered from mcp-session-id, header or User-Agent;
  // `owner` the MCP session, so two tabs of one client keep their own element indices apart.
  server(clientHint, owner, grant = null) {
    const s = new Server({ name: "codeskydive", version: VERSION }, { capabilities: { tools: {} } });
    s.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));
    s.setRequestHandler(CallToolRequestSchema, async (req, extra) => {
      const client = s.getClientVersion()?.name ?? clientHint ?? "unknown";
      return this.call(req.params.name, req.params.arguments, client, { owner: owner ?? undefined, queued: extra?.signal ?? null, grant });
    });
    return s;
  }
}

// The lane of one observe or act: its app; alone on the whole desktop when a step draws with the
// real mouse or the plan drives WeChat in the foreground (keyguard.js); shared with other plans on the app when every step is pointer-only (coordinates,
// drags, vision clicks, shifts by AX text, waits). Typing and keys go to the app's focused
// element, and element indices change with any AX dump of the app, so those plans run alone on it
// (indexed: the indices must come from this agent's own last read of the app). A single-screen app
// (Device Hub streams one physical iPhone) is never shared: every tap changes the one screen the
// other agent's plan was made for, so its plans run whole, one after another.
export function laneOf(name, args = {}) {
  const steps = name === "act" && Array.isArray(args.steps) ? args.steps.filter((s) => s && typeof s === "object") : [];
  const exclusive = steps.some((s) => "draw" in s) || needsFront(args.app, steps);
  const shared = name === "act" && !exclusive && steps.length > 0 && steps.every(pointerOnly) && !singleScreen(args.app);
  const indexed = steps.some((s) => ("click" in s && !Array.isArray(s.click)) || ("scroll" in s && !Array.isArray(s.scroll?.target)));
  return { app: typeof args.app === "string" && args.app ? args.app : null, exclusive, shared, indexed };
}

const SINGLE_SCREEN = ["com.apple.dt.devices", "device hub", "devicehub"];
export function singleScreen(app) {
  const s = String(app ?? "").trim().toLowerCase();
  const base = (s.split("/").filter(Boolean).pop() ?? "").replace(/\.app$/, "");
  return SINGLE_SCREEN.includes(s) || SINGLE_SCREEN.includes(base);
}

function pointerOnly(s) {
  if ("click" in s) return Array.isArray(s.click);
  if ("scroll" in s) return Array.isArray(s.scroll?.target);
  // Excel content steps: each Excel call is atomic and needs no focus, so agents writing one sheet interleave.
  return ["drag", "strokes", "locate_click", "shift", "wait", "jianying", ...SHEET_STEPS].some((k) => k in s);
}

// The pixel size of a screenshot, stated beside it: click, drag and draw coordinates are read in
// the space of the app's last screenshot, and a model cannot always tell an image's size.
function sizeNote(buf) {
  const s = imageSize(buf);
  return { type: "text", text: s ? `Screenshot: ${s.width}x${s.height} px. Coordinates (click, drag, draw) are pixels of this image.` : "Screenshot attached." };
}

function image(buf) {
  return { type: "image", data: buf.toString("base64"), mimeType: imageSize(buf)?.mime ?? "image/jpeg" };
}
