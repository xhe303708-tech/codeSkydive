// Vision: grounding (where is X?) and checks (is Y true?) on one frame, through a Provider.
import { Provider } from "./provider.js";
import { fallbacksOf, switchesOn, unanswered } from "../relay/chain.js";
import {
  imageSize, locatePrompt, locateManyPrompt, LOCATE_SYSTEM, parsePair, parsePairs, parseYes,
} from "./grounding.js";
import { buildFrameInfo, modelToFrame, normalizeConvention, tokenInfo } from "./coords.js";
import { loadModelCalibration } from "./calibrate.js";

// How several targets on one frame are grounded: "batch" asks once for every point (one
// prefill of the image), "parallel" sends one request per target at once, "sequential" one
// after another. oMLX serializes parallel requests, so there "parallel" is the slowest.
export const MULTI_MODES = ["batch", "parallel", "sequential"];

// A network error: the model server is not there, not a wrong answer.
const UNREACHABLE = /fetch failed|ECONNREFUSED|ENOTFOUND|ECONNRESET/;
// A relay's refusal or server error ("<name>: HTTP 503 ..."), which its fallbacks may not share.
const REFUSED = (e) => { const s = Number(/: HTTP (\d{3})/.exec(String(e?.message ?? ""))?.[1]); return s > 0 && switchesOn(s); };

export class Vision {
  // fallback (optional): () => a provider config to use when this one's server is unreachable, or
  // null. A caller may offer another configured provider so a computer with no local vision model
  // still grounds clicks.
  constructor(providerCfg, { fallback = null } = {}) {
    this.provider = new Provider(providerCfg);
    this.fallback = fallback;
    this.cfg = providerCfg;
    this.chain = new Map(); // fallback provider name -> Provider (its own URL, key, format and convention)
    this.spare = null; // {key, provider}: the fallback Provider, kept while its config is unchanged
    this.multi = providerCfg.multiTarget ?? "batch";
    if (!MULTI_MODES.includes(this.multi)) throw new Error(`multiTarget must be one of ${MULTI_MODES.join(", ")}`);
  }

  frame(buf) {
    const size = imageSize(buf);
    if (!size) throw new Error("frame is neither PNG nor JPEG");
    return { bytes: buf, mime: size.mime, size };
  }

  // Centre of the described element in frame pixels, or point null. Streaming providers stop
  // as soon as a labelled coordinate pair is complete.
  // Run fn(provider) on the configured provider; when its server is unreachable and a fallback is
  // offered, run it again on the fallback.
  // Before that, the provider's own fallbacks (relay failover, src/relay/chain.js) in their order.
  async via(fn) {
    try { return await fn(this.provider); } catch (first) {
      let e = first;
      for (const c of fallbacksOf(this.cfg)) {
        if (!(UNREACHABLE.test(String(e?.message ?? e)) || unanswered(e) || REFUSED(e))) break;
        if (!this.chain.has(c.name)) this.chain.set(c.name, new Provider(c));
        try { return await fn(this.chain.get(c.name)); } catch (next) { e = next; }
      }
      e = first;
      const cfg = UNREACHABLE.test(String(e?.message ?? e)) ? this.fallback?.() : null;
      if (!cfg) throw e;
      const key = `${cfg.baseUrl}|${cfg.model}|${cfg.apiKey ?? ""}`;
      if (this.spare?.key !== key) this.spare = { key, provider: new Provider(cfg) };
      return fn(this.spare.provider);
    }
  }

  providerKey(p) {
    return `${p.name ?? this.cfg?.name ?? "provider"}/${p.model}`;
  }

  // Measured per-model profile: { convention, maxWidth, imageMode, somMaxMarks } (fields present).
  // Intentional best-effort read-only lookup: a corrupt/missing store falls back to defaults.
  resolveProfile(p, opts) {
    try {
      return loadModelCalibration(p.model, { providerKey: this.providerKey(p), stateDir: opts?.stateDir }) ?? {};
    } catch { return {}; }
  }

  // Convention resolution, in order: explicit per-call override -> measured model calibration
  // (models[model] / stored provider entry) -> provider config -> default norm1000.
  resolveConvention(p, opts) {
    if (opts.convention) return normalizeConvention(opts.convention);
    const profile = this.resolveProfile(p, opts);
    return normalizeConvention(profile.convention ?? p.convention ?? "norm1000");
  }
}

// Build the coords.js info object from the decoded image and optional frame meta (token /
// content size / crop). meta.token is a Lane 3 observeFrame token; without one, the decoded
// image size is treated as the full frame.
function frameInfoFrom(image, meta = {}) {
  if (meta.token) return tokenInfo(meta.token);
  return buildFrameInfo({
    sourceWidth: image.size.width,
    sourceHeight: image.size.height,
    contentWidth: meta.contentWidth ?? image.size.width,
    contentHeight: meta.contentHeight ?? image.size.height,
    cropOrigin: meta.cropOrigin ?? [0, 0],
    cropSize: meta.cropSize,
  });
}

// Convert a raw model pair to uncropped source content pixels. For `pixels` results on an
// annotated frame, the model may read coordinates off the whole PNG (including the 44px left /
// 30px top ruler border); subtract the content offset first so pixel/norm modes don't drift by
// the margin. Returns null when the point lands outside the source bounds.
function convertPair(pair, conv, info, meta = {}) {
  if (!pair) return null;
  let [a, b] = pair;
  if (conv === "pixels" && meta.contentOffset) {
    a -= meta.contentOffset[0];
    b -= meta.contentOffset[1];
  }
  const [ux, uy] = modelToFrame([a, b], conv, info);
  const sw = info.sourceWidth ?? info.contentWidth;
  const sh = info.sourceHeight ?? info.contentHeight;
  if (ux < 0 || uy < 0 || ux > sw || uy > sh) return null;
  return [ux, uy];
}

// Attach the locate helpers to the class prototype (kept on Vision for the existing API).
Object.assign(Vision.prototype, {
  locate(buf, description, opts = {}) {
    const image = this.frame(buf);
    return this.via((p) => this.locateOn(p, image, description, opts));
  },

  async locateOn(p, image, description, opts = {}) {
    const profile = this.resolveProfile(p, opts);
    const conv = this.resolveConvention(p, opts);
    const meta = opts.meta ?? {};
    const info = frameInfoFrom(image, meta);
    const annotate = {
      rulers: opts.rulers ?? opts.annotate?.rulers,
      som: opts.som ?? opts.annotate?.som,
    };
    const r = await p.ask(image, locatePrompt(description, conv, image.size, annotate), {
      system: LOCATE_SYSTEM,
      signal: opts.signal,
      done: (text) => parsePair(text, false) !== null,
    });
    const rawPair = parsePair(r.text, true);
    const point = convertPair(rawPair, conv, info, meta);
    let reason = null;
    let code = "ok";
    if (r.aborted) { reason = "aborted"; code = "aborted"; }
    else if (!rawPair) { reason = "no coordinate pair in model answer"; code = "no-point"; }
    else if (!point) { reason = "coordinate outside source bounds"; code = "out-of-bounds"; }
    const profileOut = {};
    if (profile.maxWidth != null) profileOut.maxWidth = profile.maxWidth;
    if (profile.imageMode) profileOut.imageMode = profile.imageMode;
    if (profile.somMaxMarks != null) profileOut.somMaxMarks = profile.somMaxMarks;
    return { point, raw: r.text, ms: r.ms, firstTokenMs: r.firstTokenMs, aborted: r.aborted, size: image.size, convention: conv, reason, code, profile: profileOut };
  },

  // Every target in one model call; generation stops once all pairs are in. Returns one result
  // per description, or null when the model did not return exactly one pair per target.
  locateBatch(buf, descriptions, opts = {}) {
    const image = this.frame(buf);
    return this.via((p) => this.locateBatchOn(p, image, descriptions, opts));
  },

  async locateBatchOn(p, image, descriptions, opts = {}) {
    const conv = this.resolveConvention(p, opts);
    const meta = opts.meta ?? {};
    const info = frameInfoFrom(image, meta);
    const n = descriptions.length;
    const r = await p.ask(image, locateManyPrompt(descriptions, conv, image.size), {
      system: LOCATE_SYSTEM,
      signal: opts.signal,
      done: (text) => parsePairs(text).length >= n,
      maxTokens: Math.max(p.maxTokens, 24 * n + 32),
    });
    const pairs = parsePairs(r.text);
    if (pairs.length < n) return null;
    return pairs.slice(0, n).map((pair) => ({
      point: convertPair(pair, conv, info, meta), raw: r.text, ms: r.ms, firstTokenMs: r.firstTokenMs, aborted: r.aborted, size: image.size, batch: n,
    }));
  },

  // Several targets on the same frame, by the configured mode; batch falls back to sequential
  // when the answer does not hold one point per target. The optional signal reaches every call.
  async locateMany(buf, descriptions, mode = this.multi, opts = {}) {
    if (mode === "batch") {
      const r = await this.locateBatch(buf, descriptions, opts);
      if (r && r.every((x) => x.point)) return r;
      mode = "sequential";
    }
    if (mode === "parallel") return Promise.all(descriptions.map((d) => this.locate(buf, d, opts)));
    const out = [];
    for (const d of descriptions) out.push(await this.locate(buf, d, opts));
    return out;
  },

  async check(buf, question, { signal } = {}) {
    const image = this.frame(buf);
    const r = await this.via((p) => p.ask(image, `${question}\nAnswer only "yes" or "no".`, {
      signal,
      done: (text) => /\b(yes|no)\b|是|否/i.test(text),
    }));
    return { yes: parseYes(r.text), raw: r.text, ms: r.ms };
  },
});
