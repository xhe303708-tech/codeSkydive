// A1 audit: static/offline boundary and protocol checks for the Doubao Seed-Realtime planner.
// These lock in what the audit found: the DoubaoBrain is a separate class from RealtimeBrain, the
// /agent/audio raw-PCM route belongs to the Gemini Live listener only, and the Doubao session contract
// (16 kHz input / 24 kHz output, 640-byte cue packets, session.create fields). No network or real audio.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { DoubaoBrain, CUE_NOTE } from "../src/agent/doubao.js";
import { RealtimeBrain } from "../src/agent/realtime.js";
import { cuePcm } from "../src/agent/doubao-cue.js";
import { liveProvider, LIVE_URL } from "../src/voice/live.js";

const PACKET = 640; // 20 ms at 16 kHz, mono, PCM16

// A fake WebSocket: fires onopen like a real socket, and `script(msg, sock)` answers each message the
// brain sends. `emit(v)` dispatches a server message to the brain's current onmessage handler.
function fakeSocket(script, sent = []) {
  class FakeSocket {
    constructor(url, opts) { Object.assign(this, { url, opts, readyState: 1 }); setImmediate(() => this.onopen?.()); }
    send(m) { const v = JSON.parse(m); sent.push(v); setImmediate(() => script?.(v, this)); }
    emit(v) { this.onmessage?.({ data: JSON.stringify(v) }); }
    close() { this.readyState = 3; }
  }
  return { FakeSocket, sent };
}

// Answer a session.create, then a finished response so the turn ends without an idle timeout.
function settle(sock) {
  setImmediate(() => {
    sock.emit({ type: "response.output_text.done", text: "ok" });
    sock.emit({ type: "response.done", usage: {} });
  });
}

const baseProvider = { name: "doubao-live", realtime: "doubao", model: "1.3.0.0", video: false, idleMs: 40, apiKey: "***MASKED***" };

test("DoubaoBrain is not a RealtimeBrain and lacks the raw-audio surface the /agent/audio route sets up", () => {
  const brain = new DoubaoBrain({ ...baseProvider }, { WebSocket: fakeSocket().FakeSocket, pace: 0 });
  try {
    assert.ok(!(brain instanceof RealtimeBrain), "the audio.js route checks instanceof RealtimeBrain");
    for (const method of ["sendAudio", "onLive", "onCancel", "audioEnd"]) {
      assert.equal(typeof brain[method], "undefined", `audio route would assign brain.${method}`);
    }
    assert.equal(typeof brain.sendFrame, "function", "video frames still go through the Doubao session");
  } finally { brain.close(); }
});

test("liveProvider only selects Gemini Live; a doubao-live planner does not own the raw voice route", () => {
  const onlyDoubao = [{ name: "doubao-live", realtime: "doubao", model: "1.3.0.0" }];
  const { provider } = liveProvider(onlyDoubao, "doubao-live");
  assert.equal(provider.name, "gemini-live", "falls back to the default Gemini Live provider, not the doubao one");
  assert.notEqual(provider.realtime, "doubao");
  assert.match(LIVE_URL, /BidiGenerateContent$/, "the listener endpoint is the Gemini Bidi stream");
});

test("session.create carries the Doubao Seed-Realtime contract: 16 kHz PCM in, 24 kHz pcm_s16le out, tools mapped", async () => {
  let created = null;
  const { FakeSocket } = fakeSocket((v, sock) => {
    if (v.type === "session.create") {
      created = v.session;
      sock.emit({ type: "session.created" });
      settle(sock);
    }
  });
  const brain = new DoubaoBrain({ ...baseProvider }, {
    WebSocket: FakeSocket,
    cue: async () => Buffer.alloc(0),
    pace: 0,
  });
  try {
    await brain.turn({
      messages: [{ role: "user", content: "hello" }],
      tools: [{ type: "function", function: { name: "t", description: "do it", parameters: { type: "object", properties: { a: { type: "string" } } } } }],
    });
    assert.equal(created.model, "1.3.0.0");
    assert.equal(created.audio.input.format.type, "pcm");
    assert.equal(created.audio.input.format.rate, 16000);
    assert.equal(created.audio.output.format.type, "pcm_s16le");
    assert.equal(created.audio.output.format.rate, 24000);
    assert.deepEqual(created.tools[0], { type: "function", name: "t", description: "do it", parameters: { type: "object", properties: { a: { type: "string" } } } });
  } finally { brain.close(); }
});

test("the cue WAV is 16 kHz mono 16-bit and the cue is framed in 640-byte 20 ms packets", async () => {
  const cue = await cuePcm();
  const cuePath = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "agent", "doubao-cue.wav");
  const header = readFileSync(cuePath);
  assert.equal(header.readUInt32LE(24), 16000); // sample rate
  assert.equal(header.readUInt16LE(22), 1); // channels
  assert.equal(header.readUInt16LE(34), 16); // bits per sample
  assert.ok(cue.length > 0);
  const packets = Math.ceil(cue.length / PACKET);
  const last = cue.length - (packets - 1) * PACKET;
  assert.ok(last > 0 && last <= PACKET, "the final cue packet is a partial packet, never a trailing overshoot");

  const sent = [];
  const { FakeSocket } = fakeSocket((v, sock) => {
    if (v.type === "session.create") sock.emit({ type: "session.created" });
    // Keep the turn alive until the full cue has been appended and committed, like a real reply would.
    if (v.type === "input_audio_buffer.commit") settle(sock);
  }, sent);
  const brain = new DoubaoBrain({ ...baseProvider }, {
    WebSocket: FakeSocket,
    cue: async () => cue,
    pace: 0,
  });
  try {
    await brain.turn({ messages: [{ role: "user", content: "hi" }], tools: [] });
    const appends = sent.filter((v) => v.type === "input_audio_buffer.append");
    assert.equal(appends.length, packets, "one 640-byte (or smaller final) append per packet");
    for (const a of appends) {
      const raw = Buffer.from(a.audio, "base64");
      assert.ok(raw.length > 0 && raw.length <= PACKET, "each appended packet is at most 20 ms");
    }
  } finally { brain.close(); }
});

test("a missing API key rejects the turn with a clear message, before any socket opens", async () => {
  const brain = new DoubaoBrain({ name: "doubao-live", realtime: "doubao", model: "1.3.0.0", video: false }, {});
  try {
    await assert.rejects(
      () => brain.turn({ messages: [{ role: "user", content: "hi" }], tools: [] }),
      /no API key/,
    );
  } finally { brain.close(); }
});

test("boundary: after close() the instance is permanently marked closed and cannot reopen (documented)", async () => {
  const { FakeSocket } = fakeSocket((v, sock) => { sock.emit({ type: "session.created" }); settle(sock); });
  const brain = new DoubaoBrain({ ...baseProvider }, {
    WebSocket: FakeSocket,
    cue: async () => Buffer.alloc(0),
    pace: 0,
  });
  await brain.turn({ messages: [{ role: "user", content: "hi" }], tools: [] });
  brain.close();
  assert.equal(brain.closed, true);
  await assert.rejects(
    () => brain.turn({ messages: [{ role: "user", content: "again" }], tools: [] }),
    /closed/,
  );
});

test("the stock instructions keep the CUE_NOTE that treats a spoken phrase as only a start signal", () => {
  const brain = new DoubaoBrain({ ...baseProvider }, {});
  try {
    const out = brain.instructions([{ role: "user", content: "do the thing" }]);
    assert.match(out, new RegExp(CUE_NOTE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.match(CUE_NOTE, /cue|phrase|signal/i);
  } finally { brain.close(); }
});
