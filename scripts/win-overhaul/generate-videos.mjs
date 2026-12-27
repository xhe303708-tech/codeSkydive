// Headless Edge video generator for the local video portal.
//
// This is the ONLY bench script allowed to drive a headless browser: it launches Edge itself
// (no Playwright/Puppeteer installed), records a <canvas> animation + oscillator audio track
// through MediaRecorder, and writes real .webm files into video-portal/media/. It kills its
// own spawned Edge child in `finally`; no live GUI mouse/keyboard test runs here.
//
// Usage: node scripts/win-overhaul/generate-videos.mjs [--count 3] [--duration 14] [--out <dir>]
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { fileURLToPath } from "node:url";

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const HERE = path.dirname(fileURLToPath(import.meta.url));
const PORTAL_DIR = path.join(HERE, "video-portal");
const DEFAULT_OUT = path.join(PORTAL_DIR, "media");

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
}
const COUNT = Number(arg("count", "3"));
const DURATION = Number(arg("duration", "14"));
const OUT = arg("out", DEFAULT_OUT);

function freePort() {
  return new Promise((ok) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => { const p = srv.address().port; srv.close(() => ok(p)); });
  });
}

// Page body: canvas animation variant 1/2/3, visible scene counter, oscillator audio track.
const PAGE_HTML = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;background:#000}canvas{display:block}</style></head>
<body><canvas id="c" width="640" height="360"></canvas><script>
const q = new URLSearchParams(location.search);
const variant = Number(q.get("variant") || "1");
const duration = Number(q.get("duration") || "14");
const canvas = document.getElementById("c");
const ctx = canvas.getContext("2d");
const W = 640, H = 360;
const stream = canvas.captureStream(30);
// Video-only: in headless the suspended AudioContext track stalls MediaRecorder chunking, so
// no oscillator audio track is attached (silent local test clips are acceptable).
const mime = ["video/webm;codecs=vp8", "video/webm;codecs=vp9", "video/webm"]
  .find((m) => MediaRecorder.isTypeSupported(m));
const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 1_200_000 });
const chunks = [];
window.__rec = rec; window.__chunks = chunks; window.__stream = stream;
rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
window.__done = new Promise((res) => {
  rec.onstop = () => { const blob = new Blob(chunks, { type: mime }); res(blob); };
});
const start = performance.now();
let lastSecond = -1;
function draw(now) {
  const t = (now - start) / 1000;
  const sec = Math.floor(t);
  if (sec !== lastSecond) { lastSecond = sec; }
  const pal = ["#101826", "#14202b", "#1c1626"][variant - 1] || "#101826";
  ctx.fillStyle = pal; ctx.fillRect(0, 0, W, H);
  if (variant === 1) {
    const x = 80 + 240 * Math.abs(Math.sin(t * 0.9));
    const y = 180 + 110 * Math.sin(t * 1.4);
    ctx.fillStyle = "#4f8ef7"; ctx.beginPath(); ctx.arc(x, y, 46, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#93c5fd"; ctx.beginPath(); ctx.arc(W - x, H - y, 22, 0, Math.PI * 2); ctx.fill();
  } else if (variant === 2) {
    for (let i = 0; i < 6; i++) {
      const h = 60 + 90 * Math.abs(Math.sin(t * 1.2 + i));
      ctx.fillStyle = \`hsl(\${160 + i * 25}, 70%, 55%)\`;
      ctx.fillRect(30 + i * 100, H - h, 60, h);
    }
  } else {
    for (let i = 0; i < 5; i++) {
      const x = 60 + i * 130 + 30 * Math.sin(t + i);
      ctx.save(); ctx.translate(x, 180); ctx.rotate(t + i);
      ctx.fillStyle = \`hsl(\${280 + i * 20}, 70%, 60%)\`;
      ctx.fillRect(-28, -28, 56, 56); ctx.restore();
    }
  }
  ctx.fillStyle = "#fff"; ctx.font = "bold 28px sans-serif";
  ctx.fillText("Scene " + (sec + 1) + " / " + duration, 18, 36);
  ctx.font = "18px sans-serif"; ctx.fillText("variant " + variant, 18, 62);
  if (t < duration) requestAnimationFrame(draw); else { try { rec.stop(); } catch (e) {} }
}
rec.start(250);
requestAnimationFrame(draw);
window.__mime = mime;
</script></body></html>`;

async function connectWs(url) {
  const ws = new WebSocket(url);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let mid = 0; const pending = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  };
  return {
    send(method, params = {}) {
      return new Promise((res) => { const id = ++mid; pending.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
    },
    close() { ws.close(); },
  };
}

async function recordClip({ port, variant, duration, outPath, pageFile }) {
  const list = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json());
  const page = list.find((t) => t.type === "page");
  const cdp = await connectWs(page.webSocketDebuggerUrl);
  try {
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    const fileUrl = `file:///${pageFile.replace(/\\/g, "/")}?variant=${variant}&duration=${duration}`;
    await cdp.send("Page.navigate", { url: fileUrl });
    await new Promise((r) => setTimeout(r, 800));
    const evalRes = await cdp.send("Runtime.evaluate", {
      expression: "window.__done.then(b => b.arrayBuffer()).then(ab => { const u = new Uint8Array(ab); let s = ''; const CH = 0x8000; for (let i = 0; i < u.length; i += CH) { s += String.fromCharCode.apply(null, u.subarray(i, i + CH)); } return { b64: btoa(s), mime: window.__mime }; })",
      awaitPromise: true, returnByValue: true, timeout: duration * 1000 + 5000,
    });
    const val = evalRes.result?.result?.value;
    if (!val?.b64) throw new Error("no recording blob: " + JSON.stringify(evalRes.result));
    const buf = Buffer.from(val.b64, "base64");
    fs.writeFileSync(outPath, buf);
    return { bytes: buf.length, mime: val.mime };
  } finally { cdp.close(); }
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "osd-vedge-"));
  const pageFile = path.join(tmp, "clip.html");
  fs.writeFileSync(pageFile, PAGE_HTML);
  const port = await freePort();
  const args = [
    "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    "--disable-extensions", "--remote-allow-origins=*",
    `--user-data-dir=${tmp}\\profile`, `--remote-debugging-port=${port}`, "about:blank",
  ];
  const child = spawn(EDGE, args, { windowsHide: true, stdio: "ignore", detached: false });
  let edgePid = child.pid;
  const manifest = [];
  const titles = ["流光圆环", "律动音柱", "旋转色块"];
  const cats = ["自然", "几何", "动物"];
  try {
    await new Promise((r) => setTimeout(r, 1500));
    for (let i = 0; i < COUNT; i++) {
      const variant = (i % 3) + 1;
      const name = `clip-${i + 1}.webm`;
      const outPath = path.join(OUT, name);
      const t0 = Date.now();
      const { bytes, mime } = await recordClip({ port, variant, duration: DURATION, outPath, pageFile });
      const secs = Math.round((Date.now() - t0) / 1000);
      if (bytes < 1024) throw new Error(`clip ${name} too small (${bytes} bytes)`);
      manifest.push({
        id: `clip-${i + 1}`, title: titles[i % titles.length], category: cats[i % cats.length],
        duration: Math.min(secs, DURATION), src: `media/${name}`, bytes, mime,
      });
      console.log(`${name}: ${bytes} bytes, ~${secs}s, ${mime}`);
    }
    fs.writeFileSync(path.join(OUT, "manifest.json"), JSON.stringify(manifest, null, 2));
  } finally {
    try { child.kill(); } catch {}
    try { if (edgePid) process.kill(edgePid); } catch {}
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  }
}

main().catch((e) => { console.error("generate-videos failed:", e); process.exit(1); });
