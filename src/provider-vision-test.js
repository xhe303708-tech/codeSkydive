// Vision grounding test for a saved or unsaved provider: draws a small test PNG in memory (a red square
// on a light background, no screen capture or native helper needed), asks the model to locate the square
// in the form's coordinate convention, and parses the point back to pixels. Reports both whether the
// model answered with a valid point on the image and whether that point lands on the target square.

import { deflateSync } from "node:zlib";
import { resolveApiKey } from "./config.js";
import { normalizeBaseUrl, redact } from "./providers.js";
import { testProvider } from "./provider-test.js";
import { Provider } from "./vision/provider.js";
import { LOCATE_SYSTEM, locatePrompt, parsePair, toPixels } from "./vision/grounding.js";

const W = 240, H = 160, BOX = [130, 80, 170, 120]; // x0, y0, x1, y1 (40x40); centre (150, 100)
const TARGET = [150, 100];
const HIT_RADIUS = 32; // square half-diagonal ~28px plus small tolerance

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const head = Buffer.from(type, "ascii");
  const len = Buffer.alloc(4), crc = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  crc.writeUInt32BE(crc32(Buffer.concat([head, data])), 0);
  return Buffer.concat([len, head, data, crc]);
}

/** A 240x160 RGB PNG with one solid red square centred at (150, 100). Pure JS, zero native deps. */
export function testSquarePng() {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0; // 8-bit RGB
  const raw = Buffer.alloc((W * 3 + 1) * H);
  for (let y = 0; y < H; y++) {
    const row = y * (W * 3 + 1);
    raw[row] = 0;
    for (let x = 0; x < W; x++) {
      const inBox = x >= BOX[0] && x < BOX[2] && y >= BOX[1] && y < BOX[3];
      const o = row + 1 + x * 3;
      raw[o] = inBox ? 232 : 242;
      raw[o + 1] = inBox ? 28 : 242;
      raw[o + 2] = inBox ? 28 : 242;
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * Run the visual grounding test. Uses the form's format (auto-detected first if "auto"), stream setting,
 * coordinate convention and unsaved key. Returns {ok, vision, format, model, ms?, point?, target, reply?,
 * error?, hint?} — ok means the model returned a valid point inside the image; vision means it hit the square.
 */
export async function testVisionProvider(p, { fetch: f = fetch, env = process.env, timeoutMs = 45000 } = {}) {
  let format = p.format;
  let auth = p.auth;
  let baseUrl = p.baseUrl;
  if (!format || format === "auto") {
    const probe = await testProvider({ ...p, stream: false }, { fetch: f, env, timeoutMs: Math.min(timeoutMs, 20000) });
    if (!probe.ok) return { ok: false, vision: false, stage: "connect", target: TARGET, error: probe.error ?? `HTTP ${probe.status}`, ...(probe.hint && { hint: probe.hint }) };
    format = probe.format;
    auth = probe.auth ?? auth;
    baseUrl = probe.base_url ?? baseUrl;
  }
  let normBase;
  try { normBase = normalizeBaseUrl(baseUrl, format); } catch (e) { return { ok: false, vision: false, target: TARGET, error: e.message }; }

  const convention = p.convention ?? "pixels";
  const png = testSquarePng();
  let key;
  try { key = p.apiKey ?? resolveApiKey({ ...p, baseUrl: normBase, format }, env); } catch (e) { return { ok: false, vision: false, target: TARGET, error: `API key lookup failed: ${redact(e.message)}` }; }

  let provider;
  try {
    provider = new Provider({
      name: p.name ?? "vision-test", baseUrl: normBase, model: p.model, format, convention,
      apiKey: key, stream: p.stream ?? true, auth, timeoutMs, maxTokens: 2048,
      ...(p.extraBody && { extraBody: p.extraBody }),
    });
  } catch (e) {
    return { ok: false, vision: false, target: TARGET, error: redact(e.message, key) };
  }

  try {
    const res = await provider.ask({ bytes: png, mime: "image/png" }, locatePrompt("the solid red square", convention, { width: W, height: H }), { system: LOCATE_SYSTEM, maxTokens: 2048 });
    const pair = parsePair(res.text, true);
    const point = toPixels(pair, convention, { width: W, height: H });
    const reply = redact(res.text, key).slice(0, 200);
    const common = { format, model: p.model, convention, ms: res.ms, target: TARGET, reply };
    if (!pair) {
      return { ...common, ok: false, vision: false, point: null, error: "no coordinate pair found in the model's reply (a text-only model cannot ground clicks)", hint: "use a vision-capable model (such as Qwen-VL, GPT-4o or Claude) for vision, or check the model's coordinates prompt" };
    }
    if (!point) {
      return { ...common, ok: false, vision: false, point: null, raw_pair: pair, error: "the model answered a point outside the image bounds", hint: "the coordinate format looks wrong for this model: try pixels, norm1000 (0-1000 [x,y]) or norm1000yx (0-1000 [y,x], Gemini)" };
    }
    const distance = Math.round(Math.hypot(point[0] - TARGET[0], point[1] - TARGET[1]));
    const vision = distance <= HIT_RADIUS;
    return {
      ...common, ok: true, vision, point, distance,
      ...(!vision && { hint: "the model sees the image but the point misses the target: check the coordinate format (pixels vs norm1000 vs norm1000yx)" }),
    };
  } catch (e) {
    const msg = redact(e.message ?? e, key);
    const noVision = /image|vision|multimodal|modality|content type|unsupported/i.test(msg);
    return { ok: false, vision: false, format, model: p.model, convention, target: TARGET, error: msg.slice(0, 300), ...(noVision && { hint: "the model or endpoint rejected the image input: it may not support vision" }) };
  }
}
