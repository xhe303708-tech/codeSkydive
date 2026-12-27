// HTTP routes for local voice models, used by Settings > Voice and the command bar on macOS and Windows:
//   GET  /voice/models                      runtime, models, their install state and download progress
//   POST /voice/models/install  {id}        download (the runtime too, the first time); returns at once
//   POST /voice/models/cancel   {id}        stop a download
//   POST /voice/models/remove   {id}        delete a downloaded model, forget an added one
//   POST /voice/models/add      {name, url, sha256?} | {name, path}   add a model by link or folder
//   POST /voice/models/load     {id}        load the model now, so the first take starts without a wait
//   WS   /voice/stream?model=<id>           binary frames: Float32 LE samples, 16 kHz mono; text "Done"
//                                           ends the audio. Text frames back: {text, segment, is_final,
//                                           is_eof} as sherpa-onnx's server sends, or {error}; &phrases=
//                                           adds hotwords.
import { acceptWebSocket } from "./ws.js";
import { readJsonObject } from "../http-body.js";
import { ttsRoute } from "./tts-routes.js";

// Speech onset and the first words of a take, logged once each, so the time from speaking to the first text
// and to the first action (agent/early.js) can be read from the service log.
const ONSET_LEVEL = 0.01;
const level = (f) => Math.sqrt(f.reduce((sum, x) => sum + x * x, 0) / (f.length || 1));

function json(res, code, value) {
  res.writeHead(code, { "content-type": "application/json" });
  res.end(JSON.stringify(value));
}

export async function voiceRoute(req, res, url, voice) {
  try {
    if (url.pathname.startsWith("/voice/tts")) return ttsRoute(req, res, url);
    if (url.pathname === "/voice/models" && req.method === "GET") return json(res, 200, voice.list());
    if (req.method !== "POST") return json(res, 404, { error: "not found" });
    const b = await readJsonObject(req);
    switch (url.pathname) {
      case "/voice/models/install": voice.install(b.id); break;
      case "/voice/models/cancel": voice.cancel(b.id); break;
      case "/voice/models/remove": voice.remove(b.id); break;
      case "/voice/models/add": return json(res, 200, { id: voice.add(b), ...voice.list() });
      case "/voice/models/load": await voice.ready(b.id); break;
      default: return json(res, 404, { error: "not found" });
    }
    return json(res, 200, voice.list());
  } catch (e) {
    return json(res, e.status ?? 400, { error: e.message });
  }
}

/** The HTTP server's "upgrade" handler for /voice/stream. Returns false for any other path. */
export function voiceUpgrade(req, socket, url, voice, log = () => {}) {
  if (url.pathname !== "/voice/stream") return false;
  const ws = acceptWebSocket(req, socket);
  if (!ws) return true;
  const id = url.searchParams.get("model") ?? "";
  let stream = null, closed = false, onset = 0, worded = false, finaled = false, doneAt = 0;
  const pending = [];
  const opened = Date.now();
  ws.on("close", () => { closed = true; stream?.close(); });
  ws.on("message", (m) => {
    if (typeof m === "string") {
      if (m.trim() === "Done") {
        if (!doneAt) { doneAt = Date.now(); log(`voice: take done on ${id || "?"} ${onset ? doneAt - onset : "?"} ms after speech began`); }
        stream ? stream.done() : pending.push("Done");
      }
      return;
    }
    // A Float32Array over a copy: frames are not 4-byte aligned in the receive buffer.
    const samples = new Float32Array(new Uint8Array(m).buffer, 0, m.length >> 2);
    if (!onset && level(samples) > ONSET_LEVEL) { onset = Date.now(); log(`voice: speech began on ${id || "?"} ${onset - opened} ms into the take`); }
    stream ? stream.feed(samples) : pending.push(samples);
  });
  const open = (cb) => voice.open(id, cb, { hotwords: url.searchParams.get("phrases") ?? "" });
  open((r) => {
    if (r.type === "error") { ws.send(JSON.stringify({ error: r.message })); ws.close(); return; }
    if (!worded && r.text && r.text !== "…") { worded = true; log(`voice: first words on ${id || "?"} ${onset ? Date.now() - onset : "?"} ms after speech began`); }
    if (!finaled && r.is_final && r.text) { finaled = true; log(`voice: final text on ${id || "?"} ${onset ? Date.now() - onset : "?"} ms after speech began`); }
    ws.send(JSON.stringify({ text: r.text, segment: r.segment, is_final: r.is_final, is_eof: r.is_eof }));
    if (r.is_eof) ws.close();
  }).then((s) => {
    if (closed) { s.close(); return; }
    if (Date.now() - opened > 250) log(`voice: model ready on ${id || "?"} after ${Date.now() - opened} ms`);
    stream = s;
    for (const p of pending.splice(0)) p === "Done" ? s.done() : s.feed(p);
  }, (e) => {
    log(`voice: stream on ${id} refused: ${e.message}`);
    ws.send(JSON.stringify({ error: e.message }));
    ws.close();
  });
  return true;
}
