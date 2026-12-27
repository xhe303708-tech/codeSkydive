// Read-only live UIA+OCR frame collector for the grounding dataset.
//
// SAFETY CONTRACT (do not weaken):
//   * Spawns its OWN temporary helper on an isolated named pipe; the shared
//     service helper on the default per-user pipe is never touched.
//   * Only read-only ops are sent: `health`, `frame`, `ax`, `reset`. Every
//     other op (click/type/key/scroll/focus/open/raise/resolve/element/quit/...)
//     is rejected by an explicit whitelist guard. Note: the helper's `quit` op
//     closes a target app's windows (WM_CLOSE), it does not stop the helper, so
//     the collector never sends it; its own child process is terminated directly.
//   * It never brings a window to the foreground, changes focus, moves the
//     pointer, or launches an app. `--app <name>` is an explicit allowlist:
//     without it the collector reads the desktop/foreground frame as-is.
//   * Password fields are filtered client-side even if the helper leaks one.
//   * Only the collector's own spawned child process is terminated in cleanup.
//
// CLI (run by Coordinator / advanced users only; never from the offline test):
//   node bench/windows-grounding/collect-live.mjs [--app Calculator] \
//     [--out bench/windows-grounding/out/live] [--count 3] [--max-marks 80]
import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const READONLY_OPS = new Set(["health", "frame", "ax", "reset"]);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

function findHelperExe() {
  if (process.env.CODESKYDIVE_NATIVE_EXE && fs.existsSync(process.env.CODESKYDIVE_NATIVE_EXE)) {
    return process.env.CODESKYDIVE_NATIVE_EXE;
  }
  const candidates = [
    path.join(ROOT, "native-win", "target", "release", "codeskydive-native.exe"),
    path.join(ROOT, "native-win", "target", "debug", "codeskydive-native.exe"),
  ];
  return candidates.find((c) => fs.existsSync(c)) ?? null;
}

function isPasswordField(mark) {
  const t = String(mark.control_type ?? "").toLowerCase();
  const name = String(mark.name ?? mark.value ?? "").toLowerCase();
  const re = /password|passwd|secret|pin|密码|口令|密钥/;
  return mark.isPassword === true || t.includes("password") || re.test(name);
}

function detectLang(text) {
  return /[\u4e00-\u9fff]/.test(String(text)) ? "zh" : "en";
}

function groupOf(mark) {
  const t = String(mark.control_type ?? "").toLowerCase();
  const n = String(mark.name ?? "").toLowerCase();
  if (t.includes("menu") || n.includes("menu")) return "menu";
  if (t.includes("toolbar") || t.includes("tool")) return "toolbar";
  if (t.includes("button") || n.includes("button")) return "button";
  if (t.includes("image") || t.includes("icon") || t.includes("graphic") || t.includes("tree")) return "icon";
  return "text";
}

// Minimal JSON-lines client mirroring src/executor/native/client.js, kept
// self-contained so the bench has no import dependency on service internals.
class ReadonlyClient {
  constructor(pipePath) {
    this.path = pipePath;
    this.sock = null;
    this.pending = new Map();
    this.nextId = 0;
    this.chunks = [];
  }

  async connect(launchWaitMs = 15000, retryMs = 120) {
    const t0 = Date.now();
    for (;;) {
      try { this.sock = await dial(this.path); break; }
      catch (e) {
        if (Date.now() - t0 > launchWaitMs) throw e;
        await new Promise((r) => setTimeout(r, retryMs));
      }
    }
    const sock = this.sock;
    sock.setEncoding("utf8");
    sock.on("data", (d) => this.onData(d));
    sock.on("close", () => { if (this.sock === sock) this.sock = null; this.failAll(new Error("pipe closed")); });
    sock.on("error", () => {});
  }

  onData(chunk) {
    let from = 0;
    while (from < chunk.length) {
      const nl = chunk.indexOf("\n", from);
      if (nl < 0) { this.chunks.push(chunk.slice(from)); return; }
      let line = chunk.slice(from, nl);
      if (this.chunks.length) { this.chunks.push(line); line = this.chunks.join(""); this.chunks = []; }
      from = nl + 1;
      const msg = JSON.parse(line.trim());
      const p = this.pending.get(msg.id);
      if (!p) continue;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.ok) p.resolve(msg); else p.reject(new Error(`native ${p.op}: ${msg.error ?? "failed"}`));
    }
  }

  failAll(err) { for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(err); } this.pending.clear(); }

  call(op, args = {}, { timeoutMs = 30000 } = {}) {
    if (!READONLY_OPS.has(op)) throw new Error(`refusing non-read-only op: ${op}`);
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`native ${op} timed out`)); }, timeoutMs);
      this.pending.set(id, { op, resolve, reject, timer });
      this.sock.write(`${JSON.stringify({ id, op, ...args })}\n`);
    });
  }

  close() { this.failAll(new Error("client closed")); if (this.sock) this.sock.destroy(); this.sock = null; }
}

function dial(pathName) {
  return new Promise((resolve, reject) => {
    const s = net.createConnection(pathName);
    s.once("connect", () => { s.removeListener("error", reject); resolve(s); });
    s.once("error", reject);
  });
}

// Convert a reply mark to an annotation, applying ruler/content offsets.
function markToAnnotation(mark, frameReply, idx, imageName) {
  const [offX, offY] = frameReply.content_offset ?? [0, 0];
  const [x, y, w, h] = mark.bbox;
  const bbox = [Math.round(x + offX), Math.round(y + offY), Math.round(x + w + offX), Math.round(y + h + offY)];
  const center = mark.center ?? [(x + w / 2), (y + h / 2)];
  const point = [Math.round(center[0] + offX), Math.round(center[1] + offY)];
  const name = mark.name ?? mark.text ?? `element ${idx}`;
  const group = groupOf(mark);
  const targetKind = group === "icon" ? "icon" : group === "input" ? "input" : "text-label";
  const elementKind = ["button", "icon", "menu", "toolbar", "input"].includes(group) ? "interactive" : "text";
  const actionType = group === "input" ? "type" : "click";
  return {
    id: `live-${idx}`,
    image: imageName,
    instruction: detectLang(name) === "zh" ? `定位“${name}”元素` : `Locate the "${name}" element`,
    bbox,
    point,
    screen_size: [frameReply.width, frameReply.height],
    platform: "windows",
    language: detectLang(name),
    group,
    elementKind,
    targetKind,
    actionType,
    source: mark.source ?? "uia",
    control_type: mark.control_type ?? "",
    label: name,
  };
}

async function collectFrame(client, app, idx, outDir, opts) {
  const frameReply = await client.call("frame", {
    app,
    annotate: { som: true, rulers: false, max_marks: opts.maxMarks },
    ocr: true,
  }, { timeoutMs: opts.timeoutMs });

  const imageName = `frame-${String(idx).padStart(4, "0")}.png`;
  fs.writeFileSync(path.join(outDir, imageName), Buffer.from(frameReply.png, "base64"));

  let marks = Array.isArray(frameReply.marks) ? frameReply.marks : [];
  // Fall back to OCR word boxes when the helper returns no SoM marks.
  if (!marks.length && Array.isArray(frameReply.text)) {
    marks = frameReply.text.map((t) => ({
      bbox: [t.x, t.y, t.width, t.height],
      center: [t.x + t.width / 2, t.y + t.height / 2],
      name: t.text,
      control_type: "text",
      source: "ocr",
    }));
  }
  const annotations = [];
  let n = 0;
  for (const mark of marks) {
    if (isPasswordField(mark)) continue;
    annotations.push(markToAnnotation(mark, frameReply, idx * 1000 + n, imageName));
    n++;
  }
  return { annotations, blank: !!frameReply.blank, marks: marks.length };
}

function parseArgs(argv) {
  const out = {};
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) out[a.slice(2)] = argv[++i];
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv);
  const outDir = args.out ?? path.join(ROOT, "bench", "windows-grounding", "out", "live");
  const app = args.app ?? "";
  const count = Number(args.count ?? 1);
  const maxMarks = Number(args["max-marks"] ?? 80);
  const timeoutMs = Number(args["timeout-ms"] ?? 30000);
  const exe = findHelperExe();
  if (!exe) { console.error("helper exe not found; set CODESKYDIVE_NATIVE_EXE"); process.exit(1); }

  const pipe = args.pipe ?? `\\\\.\\pipe\\codeskydive-collect-${process.pid}-${Date.now()}`;
  fs.mkdirSync(outDir, { recursive: true });

  const child = spawn(exe, ["--pipe", pipe], {
    detached: true,
    windowsHide: true,
    stdio: "ignore",
    env: { ...process.env, CODESKYDIVE_NATIVE_SOCK: pipe },
  });
  child.unref();

  const client = new ReadonlyClient(pipe);
  const allAnnotations = [];
  try {
    await client.connect();
    const health = await client.call("health", {}, { timeoutMs: 5000 });
    for (let i = 0; i < count; i++) {
      const { annotations, blank, marks } = await collectFrame(client, app, i, outDir, { maxMarks, timeoutMs });
      allAnnotations.push(...annotations);
      console.log(JSON.stringify({ frame: i, blank, marks, annotations: annotations.length, helperPid: health.pid }));
    }
    await client.call("reset", { app });
  } finally {
    try { await client.call("reset", { app }, { timeoutMs: 3000 }); } catch { /* bindings already gone */ }
    client.close();
    if (child.exitCode == null) { try { child.kill(); } catch { /* already gone */ } }
  }
  fs.writeFileSync(path.join(outDir, "annotations.jsonl"), allAnnotations.map((a) => JSON.stringify(a)).join("\n") + "\n");
  console.log(JSON.stringify({ ok: true, frames: count, annotations: allAnnotations.length, outDir, app: app || "desktop" }));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
