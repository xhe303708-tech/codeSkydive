// Self-contained OpenAI Responses computer-tool client (SOTA §2.2.2). Fetch is injectable for
// offline tests; no static imports from src/relay or src/agent. Coordinate rule: native `computer`
// pixels read 1:1 off the clean unannotated PNG sent; convert back via tokenInfo / pixels.
import { modelToFrame, tokenInfo } from "./coords.js";

function normalizeBase(baseUrl) {
  return String(baseUrl ?? "").replace(/\/+$/, "");
}

// BaseUrl usually carries `/v1`; match relay convention, appending `/responses` or `/v1/responses`.
function endpoint(baseUrl, segment) {
  const b = normalizeBase(baseUrl);
  return /\/v\d+$/.test(b) ? `${b}/${segment}` : `${b}/v1/${segment}`;
}

async function postJson(url, body, { apiKey, fetchImpl }) {
  const headers = { "content-type": "application/json" };
  if (apiKey) headers.authorization = `Bearer ${apiKey}`; // never logged or echoed
  const res = await fetchImpl(url, { method: "POST", headers, body: JSON.stringify(body) });
  let json = null; let text = "";
  try { text = await res.text(); json = text ? JSON.parse(text) : null; } catch { /* non-JSON body */ }
  return { status: res.status, ok: res.ok, json, text: text.slice(0, 300) };
}

const toB64 = (b) => Buffer.isBuffer(b) ? b.toString("base64") : String(b ?? "");

const TOOL_UNSUPPORTED = /tool|unsupported|not supported|unknown|invalid|schema|not supported/i;
const TRANSIENT = (status) => [408, 409, 425, 429].includes(status) || status >= 500;

// Action parsing: OpenAI `computer_call.actions[]`, tolerate legacy single `action`.
const KEY_ALIASES = {
  CTRL: "Control", CONTROL: "Control", CONTROL_L: "Control",
  ENTER: "Enter", RETURN: "Enter", ESC: "Escape", ESCAPE: "Escape",
  SUPER: "Meta", META: "Meta", META_L: "Meta", WINDOWS: "Meta", WIN: "Meta",
  CMD: "Meta", COMMAND: "Meta", SHIFT: "Shift", ALT: "Alt", OPTION: "Alt",
  TAB: "Tab", SPACE: "Space", " ": "Space",
  BACKSPACE: "Backspace", DELETE: "Delete", DEL: "Delete",
  UP: "ArrowUp", DOWN: "ArrowDown", LEFT: "ArrowLeft", RIGHT: "ArrowRight",
  HOME: "Home", END: "End", PAGEUP: "PageUp", PAGEDOWN: "PageDown", CAPSLOCK: "CapsLock",
};

// Normalize a single key name: CTRL->Control, ENTER->Enter, ESC->Escape, SUPER/META/WINDOWS->Meta.
export function normalizeKey(key) {
  if (key == null) return key;
  const k = String(key).trim();
  const alias = KEY_ALIASES[k.toUpperCase()];
  return alias ?? k;
}

// Normalize a keys value: string combo ("ctrl+c") splits on "+", arrays map each entry.
function normalizeKeys(keys) {
  if (Array.isArray(keys)) return keys.map(normalizeKey);
  if (typeof keys === "string" && keys.includes("+")) return keys.split("+").map(normalizeKey);
  return normalizeKey(keys);
}

function normButton(b) {
  const v = String(b ?? "left").toLowerCase();
  return ["right", "middle"].includes(v) ? v : "left";
}

const num = (v) => Number.isFinite(Number(v)) ? Number(v) : null;
const clampWait = (ms) => Math.min(Math.max(0, Number(ms) || 0), 10_000);

// Linearly interpolate a drag start -> end into >=16 physical polyline points for smooth moves.
export function interpolateDrag(start, end, points = 16) {
  const n = Math.max(2, Math.round(points));
  const sx = num(start[0]); const sy = num(start[1]);
  const ex = num(end[0]); const ey = num(end[1]);
  const out = [];
  for (let i = 0; i < n; i += 1) {
    const t = n === 1 ? 0 : i / (n - 1);
    out.push([sx + (ex - sx) * t, sy + (ey - sy) * t]);
  }
  return out;
}

function parseAction(raw) {
  const a = raw?.action ?? raw ?? {};
  const type = a.type ?? raw?.type ?? "click";
  const common = { callId: raw.call_id, actionId: raw.action_id };
  switch (type) {
    case "click":
      return { ...common, kind: "click", x: num(a.x), y: num(a.y), button: normButton(a.button), count: a.click_count ?? a.count ?? 1 };
    case "double_click":
      return { ...common, kind: "click", x: num(a.x), y: num(a.y), button: normButton(a.button), count: 2 };
    case "move":
      return { ...common, kind: "move", x: num(a.x), y: num(a.y) };
    case "drag": {
      const start = a.start_coords ?? a.start ?? [null, null];
      const end = a.end_coords ?? a.end ?? [null, null];
      const path = Array.isArray(a.path) && a.path.length >= 2
        ? a.path.map((p) => [num(p[0]), num(p[1])])
        : interpolateDrag(start, end, 16);
      return { ...common, kind: "drag", start: [num(start[0]), num(start[1])], end: [num(end[0]), num(end[1])], points: path };
    }
    case "scroll": {
      // scroll_x/y are wheel pixels/notches; sign preserved (positive = right/down).
      const dx = a.scroll_amount_x ?? a.scroll_x ?? a.dx ?? 0;
      const dy = a.scroll_amount_y ?? a.scroll_y ?? a.dy ?? 0;
      return { ...common, kind: "scroll", x: num(a.x), y: num(a.y), dx: Number(dx) || 0, dy: Number(dy) || 0 };
    }
    case "keypress":
    case "key":
      return { ...common, kind: "key", keys: normalizeKeys(a.keys ?? a.key) };
    case "type":
      return { ...common, kind: "type", text: a.text ?? "" };
    case "wait":
      // Capped 10 s; adaptive pixel-settle early stop is the executor's job.
      return { ...common, kind: "wait", ms: clampWait(a.duration ?? a.ms ?? 0), settle: true };
    case "screenshot":
      return { ...common, kind: "screenshot" }; // capture only; never mutates the UI
    default:
      return { ...common, kind: type, x: num(a.x), y: num(a.y), raw: a };
  }
}

// Parse one computer_call into the ordered batch of internal action descriptors.
export function parseComputerCalls(item) {
  const arr = Array.isArray(item?.actions) && item.actions.length
    ? item.actions
    : item?.action ? [item.action] : [];
  return arr.map(parseAction);
}

function parseArgs(args) {
  if (args == null) return {};
  if (typeof args === "string") { try { return JSON.parse(args); } catch { return {}; } }
  return args;
}

function normalizeOutput(output) {
  const calls = [];
  for (const item of output ?? []) {
    if (item.type === "computer_call") calls.push(...parseComputerCalls(item));
    else if (item.type === "function_call") {
      calls.push({ kind: "function_call", name: item.name, arguments: parseArgs(item.arguments), callId: item.call_id });
    }
  }
  return calls;
}

// Capability cache per baseUrl+model; no repeated failing calls.
const capCache = new Map(); // `${baseUrl}|${model}` -> { prevResponseId, detailOriginal }

function capKey(baseUrl, model) { return `${normalizeBase(baseUrl)}|${model ?? ""}`; }
function getCap(baseUrl, model) {
  return capCache.get(capKey(baseUrl, model)) ?? { prevResponseId: true, detailOriginal: true };
}
function setCap(baseUrl, model, patch) {
  const k = capKey(baseUrl, model);
  capCache.set(k, { ...getCap(baseUrl, model), ...patch });
}

const PREV_ID_FAIL = /previous_response_id|previous response id/i;
const DETAIL_FAIL = /detail.{0,30}original|"original"|unsupported.{0,20}detail/i;

// Strip `detail:"original"` from screenshot parts in accumulated input items (fallback path).
function stripOriginalDetail(items) {
  const stripUrl = (u) => {
    const o = typeof u === "object" && u ? { ...u } : { url: u };
    delete o.detail;
    return o;
  };
  return (items ?? []).map((it) => {
    if (it?.output?.type === "computer_screenshot") {
      const o = { ...it.output };
      delete o.detail;
      o.image_url = stripUrl(o.image_url);
      return { ...it, output: o };
    }
    if (it?.type === "computer_screenshot") {
      const out = { ...it };
      delete out.detail;
      out.image_url = stripUrl(out.image_url);
      return out;
    }
    if (it?.image_url) return { ...it, image_url: stripUrl(it.image_url) };
    return it;
  });
}

// Probe native `computer` -> `computer_use_preview` -> minimal function tool (3 requests max).
// Network/5xx/429 are transient, NOT a definite unsupported tool.
export async function probeComputerSupport({ baseUrl, apiKey, model, fetchImpl = fetch } = {}) {
  const probes = [
    { tool: { type: "computer" }, mode: "responses-computer" },
    { tool: { type: "computer_use_preview" }, mode: "responses-computer" },
    { tool: { type: "function", name: "noop", description: "noop probe", parameters: { type: "object", properties: {} } }, mode: "responses-function" },
  ];
  let last = null;
  for (const probe of probes) {
    let res;
    try {
      res = await postJson(endpoint(baseUrl, "responses"), {
        model, input: "Reply OK", max_output_tokens: 16, tools: [probe.tool],
      }, { apiKey, fetchImpl });
    } catch (e) {
      return { supported: false, mode: "chat-completions", toolType: null, detail: `transient network: ${e.message}` };
    }
    if (res.ok) return { supported: true, mode: probe.mode, toolType: probe.tool.type, detail: `HTTP ${res.status}` };
    if (TRANSIENT(res.status)) {
      return { supported: false, mode: "chat-completions", toolType: null, detail: `transient HTTP ${res.status}` };
    }
    if (!TOOL_UNSUPPORTED.test(`${res.status} ${res.text}`)) {
      return { supported: false, mode: "chat-completions", toolType: null, detail: `HTTP ${res.status}: ${res.text}` };
    }
    last = res;
  }
  return { supported: false, mode: "chat-completions", toolType: null, detail: `tools rejected: ${last?.text ?? ""}` };
}

function buildBody({ model, inputItems, tools, previousResponseId, cap }) {
  const body = { model, input: inputItems, tools, stream: false };
  if (previousResponseId && cap.prevResponseId) body.previous_response_id = previousResponseId;
  return body;
}

// -> { response, toolCalls, degraded }. On 400 naming `previous_response_id` or `detail:"original"`,
// retry once with accumulated input items and that feature omitted; capability cached per model.
export async function runComputerStep({
  baseUrl, apiKey, model, inputItems, toolType = "computer", tools, previousResponseId, fetchImpl = fetch,
} = {}) {
  const resolvedTools = tools ?? (toolType === "function" ? computerToolDeclarations() : [{ type: "computer" }]);
  const cap = getCap(baseUrl, model);
  let res = await postJson(endpoint(baseUrl, "responses"),
    buildBody({ model, inputItems, tools: resolvedTools, previousResponseId, cap }), { apiKey, fetchImpl });

  let degraded = false;
  if (res.status === 400 && (PREV_ID_FAIL.test(res.text) || DETAIL_FAIL.test(res.text))) {
    const failPrev = PREV_ID_FAIL.test(res.text);
    const failDetail = DETAIL_FAIL.test(res.text);
    if (failPrev) setCap(baseUrl, model, { prevResponseId: false });
    if (failDetail) setCap(baseUrl, model, { detailOriginal: false });
    const retried = stripOriginalDetail(inputItems);
    res = await postJson(endpoint(baseUrl, "responses"),
      buildBody({ model, inputItems: retried, tools: resolvedTools, previousResponseId, cap: getCap(baseUrl, model) }), { apiKey, fetchImpl });
    degraded = true;
  }
  if (!res.ok) throw new Error(`responses: HTTP ${res.status} ${res.text}`);
  const response = res.json ?? {};
  return { response, toolCalls: normalizeOutput(response.output), degraded };
}

// --- Screenshot / image parts -------------------------------------------------------------

// Build the next-turn computer_call_output item carrying the screenshot.
// Responses `computer_screenshot` uses detail:"original" unless cached unsupported; the b64
// argument may be a Buffer or an already-base64 string.
export function buildComputerCallOutput({ callId, pngBase64OrBuffer, toolType = "computer", actionId, detail = "original" } = {}) {
  const b64 = toB64(pngBase64OrBuffer);
  if (toolType === "function") return { type: "function_call_output", call_id: callId, output: b64 };
  return {
    type: "computer_call_output",
    call_id: callId,
    action_id: actionId,
    output: { type: "computer_screenshot", image_url: `data:image/png;base64,${b64}`, detail },
  };
}

// Chat Completions image_url part: detail:"high" by default for universal compatibility.
export function buildImagePart(pngBase64OrBuffer, { detail = "high" } = {}) {
  return { type: "image_url", image_url: { url: `data:image/png;base64,${toB64(pngBase64OrBuffer)}`, detail } };
}

// Exact display dimensions of the PNG actually sent (what display_width/height must match).
export function frameDisplaySize(token) {
  const info = tokenInfo(token ?? {});
  return { width: info.imageWidth ?? info.sourceWidth, height: info.imageHeight ?? info.sourceHeight };
}

// Convert a clean full-frame native pixel point to source px.
export function computerPointToFrame([x, y], token) {
  return modelToFrame([x, y], "pixels", tokenInfo(token));
}

// Function-tool schemas (fallback when the native computer tool is unavailable).
const fnSchema = (name, description, properties, required) => ({
  type: "function",
  function: { name, description, parameters: { type: "object", properties, required } },
});

export function computerToolDeclarations() {
  return [
    fnSchema("click", "Click at a screen point. Prefer `mark` (the #ID badge) when the target is marked.", {
      mark: { type: "integer", description: "SoM badge ID from the latest screenshot" },
      x: { type: "number" }, y: { type: "number" }, description: { type: "string" },
      button: { type: "string", enum: ["left", "right", "middle"] }, count: { type: "integer", enum: [1, 2] },
    }, ["x", "y"]),
    fnSchema("type", "Type text into the focused element.", { text: { type: "string" } }, ["text"]),
    fnSchema("key", "Press a key or key combination.", { keys: { type: ["string", "array"], items: { type: "string" } } }, ["keys"]),
    fnSchema("scroll", "Scroll at a point.", {
      x: { type: "number" }, y: { type: "number" },
      direction: { type: "string", enum: ["up", "down", "left", "right"] }, amount: { type: "number" },
    }),
    fnSchema("open_app", "Open an application by name or alias.", { app: { type: "string" } }, ["app"]),
    fnSchema("wait", "Wait for the UI to settle.", { ms: { type: "integer" } }),
  ];
}
