// The MCP tool contracts: names, descriptions, input schemas and output schemas. Kept apart from
// Runtime so the wire contract can be imported by tests and clients without constructing the service.
import { OBSERVE_OUTPUT_SCHEMA, ACT_OUTPUT_SCHEMA } from "./mcp-output.js";
import { DISCOVERY_TOOLS } from "./discovery/index.js";

const COND = {
  type: "object",
  description: "One of {ax_contains: text} | {ax_absent: text} | {screen_changed: true} | {vision: yes/no question}",
  properties: { ax_contains: { type: "string" }, ax_absent: { type: "string" }, screen_changed: { type: "boolean" }, vision: { type: "string" } },
};
const APP = { type: "string", description: "Bundle id, app name or .app path" };
const MAX_WIDTH = { type: "number", description: "Cap the screenshot's width in pixels (e.g. 1280): a smaller image returns faster; click coordinates are then in that image's pixels" };
const STATE = { type: "string", description: "AX tree returned after the plan: \"full\" (default), \"none\", or \"a|b\" for only the lines containing a or b; compact true compacts the returned tree" };
const COMPACT = { type: "boolean", description: "Opt-in: compact the returned AX tree (drop bidi marks, collapse long same-shape rows) and make screenshots 1280-wide JPEG unless a max_width is already set for the app. Off by default, so existing output is unchanged." };

export const TOOLS = [
  {
    name: "observe",
    description: "Return an app's full accessibility tree (element indices usable by act), optionally with a screenshot. " +
      "When the tree has no content (WeChat, canvases, games) it adds the window's text, recognized on the Mac, " +
      "with each line's pixel for act {click: [x, y]}; ocr forces it on or off. A hidden app or closed main window is " +
      "reopened in the background. Background only: focus and pointer never move. Set compact true for a smaller AX tree and JPEG screenshots. Guide: GET /guides/observe/agent.md (index: GET /guides).",
    inputSchema: { type: "object", required: ["app"], properties: { app: APP, screenshot: { type: "boolean" }, ocr: { type: "boolean" }, max_width: MAX_WIDTH, compact: COMPACT } },
    outputSchema: OBSERVE_OUTPUT_SCHEMA,
  },
  {
    name: "act",
    description: "Run a whole UI plan in one call, in the background (except draw and WeChat input). steps run in order; each is one of " +
      "{click: index | [x, y], hold_ms?, modifiers?, option?} (option: with the index of a pop-up or menu button, the title of the menu item to choose; a click on one without option answers its menu's items; index: the number that starts the element's line in observe's tree, e.g. 34 for \"34 button One, ID: num1Button\"; its exact ID or name is looked up too. hold_ms: how long the button stays down, default 22; modifiers: ['cmd'|'shift'|'alt'|'ctrl'] held during the press. Coordinate clicks and drags in Device Hub (a streamed physical iPhone) carry cmd unless modifiers is given; [] sends a plain click), {type: text, to?} (to: in a chat app, the chat a message is for), {fill_password: {site}}, {key: xdotool key}, {scroll: {target, direction, pages}}, " +
      "{drag: {from: [x, y], to: [x, y]}, modifiers?}, {strokes: [[[x, y], ...], ...]} (polylines; background drags do not draw on PencilKit canvases such as Notes Markup), " +
      "{draw: [[[x, y], ...], ...]} (polylines drawn with the real mouse, which does draw on PencilKit canvases: the app comes to the front while drawing, then the pointer and the previous front app come back; only when the user asked to draw), " +
      "{locate_click: description} (the configured vision model finds and clicks it; verify with a wait), " +
      "{shift: {target, by, px_per_unit | pt_per_unit, readout?, toggle?, axis?, tolerance?}} (move the element whose AX text is target by `by` units, e.g. a timeline clip by seconds, " +
      "in a closed loop: drag, read where it went, correct; readout is the AX text of a timecode that changes with the move and is then the truth; toggle is the AX text of a switch clicked before and after, e.g. snapping; " +
      "px_per_unit is in the last screenshot's pixels; the measured scale is kept for the next shift of that element), " +
      "{quit: true} (macOS: quits the app as its Quit menu command does, so a browser closes with all its tabs; a background app ignores cmd+w, and a cmd+q key step runs as quit; the app is then not started again by a read for a while), " +
      "or {wait: condition, timeout_ms?}. `until` is a final condition; waits poll locally. " +
      "App-specific and host capabilities (Excel sheets/charts/notes/icons/pixel fill, Jianying Pro timeline ops, canvas detection/drawing, desk status) are discovered on demand via list_apps, search_actions, get_action_guide, and execute_action (legacy Excel and jianying act steps remain supported). " +
      "static_layout: true grounds consecutive locate_click steps in parallel on one frame. " +
      "WeChat logs the account out after background input, so a WeChat plan runs in the foreground: WeChat comes to the front, then the previous front app, the pointer and the clipboard come back. " +
      "It takes only {click: [x, y]}, {locate_click}, {type} (pasted, so Chinese works), {key} and {wait}; any other step refuses the whole plan. Send only what the user asked to send, to the chat they named: give window (that chat's own window title, from observe) so the keys go there, or check the chat title on a screenshot first. " +
      "Returns per-step timings and ActionResult fields (effect: confirmed|partial|unverifiable|suspected_noop|refused, optional route, evidence, hint), a plan-level effect, the AX tree after the plan (see state), and a screenshot when asked or on failure. " +
      "Guides: GET /guides/act/agent.md (also /guides/jianying/agent.md, /guides/sheet/agent.md, /guides/draw/agent.md, /guides/shift/agent.md; index: GET /guides).",
    inputSchema: {
      type: "object", required: ["app", "steps"],
      properties: {
        app: APP, steps: { type: "array", items: { type: "object" } }, until: COND,
        window: { type: "string", description: "WeChat only: the exact title of the window to send to (observe lists them). A chat opened as its own window is titled with the chat's name, so this aims text and keys at that chat even when WeChat blocks screenshots; such a plan takes only type, key and wait" },
        timeout_ms: { type: "number" }, screenshot: { type: "boolean" }, static_layout: { type: "boolean" }, state: STATE, max_width: MAX_WIDTH, compact: COMPACT,
        capture_id: { type: "string", description: "Optional capture_id from observe; indexed steps (or \"<capture_id>:<index>\" tokens) fail fast if a newer snapshot replaced it" },
      },
    },
    outputSchema: ACT_OUTPUT_SCHEMA,
  },
  ...DISCOVERY_TOOLS,
];
