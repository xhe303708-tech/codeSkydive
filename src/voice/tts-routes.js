// HTTP routes for the three-engine TTS pipeline (docs/windows-overhaul-plan.md section 6.4): status and
// model list, settings patch, speak, on-demand cloud probe, and cache housekeeping. Binary responses are
// raw WAV/MP3 bytes with an X-TTS-Engine header; every fallback leaves the service speaking the instant
// local WinRT voice on the C# side, so out-of-box turns never wait on a download or a paid API.
import { readJsonObject } from "../http-body.js";
import { readTtsSettings, writeTtsSettings } from "./tts-config.js";
import { synthesizeLocal, prewarmLocalTts, listLocalModels, installLocalModel, cancelLocalModel, removeLocalModel, clearLocalCache } from "./tts-local.js";
import { probeCloudTts, synthesizeCloud } from "./tts-cloud.js";
import { cleanSpeechText } from "./tts-text.js";

// Last cloud capability probe, kept in module memory so a speak never surprises the user with a paid
// call; the probe runs only when the Settings button or the Coordinator asks for it.
let cachedCloud = null;

function json(res, code, value) {
  res.writeHead(code, { "content-type": "application/json" });
  res.end(JSON.stringify(value));
}

function binary(res, mime, buffer, engine) {
  res.writeHead(200, { "content-type": mime, "X-TTS-Engine": engine });
  res.end(buffer);
}

function installedModel(settings, models) {
  const byId = models.find((m) => m.id === settings.modelId);
  return byId?.installed ? byId : models.find((m) => m.installed) ?? null;
}

async function speak(req, res, body) {
  const settings = readTtsSettings();
  const text = cleanSpeechText(body.text ?? "");
  if (!text) return json(res, 200, { ok: false, fallback: "system", reason: "empty text" });
  const engine = body.engine || settings.engine;
  const rate = Number.isFinite(Number(body.rate)) ? Number(body.rate) : settings.rate;
  const voice = body.voice || settings.voice || undefined;
  const models = listLocalModels();

  if (engine === "system") return json(res, 200, { ok: true, fallback: "system", reason: "system engine selected" });

  const local = installedModel(settings, models);
  const wantLocal = engine === "local" || engine === "auto";

  if (wantLocal && local) {
    try {
      const out = await synthesizeLocal(text, { modelId: local.id, rate });
      return binary(res, "audio/wav", out.wav, "local");
    } catch (e) {
      // Local load failed once: fall through to cloud/system rather than going silent.
      if (engine === "local") return json(res, 200, { ok: false, fallback: "system", reason: String(e?.message ?? e) });
    }
  } else if (engine === "local") {
    return json(res, 200, { ok: true, fallback: "system", reason: "local TTS model not downloaded" });
  }

  const wantCloud = engine === "cloud" || (engine === "auto" && cachedCloud?.supported === true);
  if (wantCloud) {
    try {
      const out = await synthesizeCloud(text, { voice, model: settings.cloudModel || "tts-1", rate });
      return binary(res, out.mime, out.audio, "cloud");
    } catch (e) {
      return json(res, 200, { ok: false, fallback: "system", reason: String(e?.message ?? e) });
    }
  }

  return json(res, 200, { ok: true, fallback: "system", reason: "no installed local model; using system voice" });
}

/**
 * Dispatch for /voice/tts/* paths. Matches the voiceRoute signature in src/voice/routes.js.
 */
export async function ttsRoute(req, res, url) {
  try {
    const path = url.pathname;
    if (req.method === "GET" && path === "/voice/tts/status") {
      return json(res, 200, { ok: true, settings: readTtsSettings(), models: listLocalModels(), cloud: cachedCloud, systemAvailable: true });
    }
    if (req.method === "GET" && path === "/voice/tts/models") {
      return json(res, 200, { ok: true, models: listLocalModels() });
    }

    const body = await readJsonObject(req);
    switch (path) {
      case "/voice/tts/install": installLocalModel(String(body.id ?? "")); return json(res, 200, { ok: true, models: listLocalModels() });
      case "/voice/tts/cancel": cancelLocalModel(String(body.id ?? "")); return json(res, 200, { ok: true, models: listLocalModels() });
      case "/voice/tts/remove": removeLocalModel(String(body.id ?? "")); return json(res, 200, { ok: true, models: listLocalModels() });
      case "/voice/tts/config": {
        const settings = writeTtsSettings(body);
        return json(res, 200, { ok: true, settings });
      }
      case "/voice/tts/speak": return await speak(req, res, body);
      case "/voice/tts/warm": {
        const settings = readTtsSettings();
        const local = installedModel(settings, listLocalModels());
        if (!local || !(settings.engine === "local" || settings.engine === "auto"))
          return json(res, 200, { ok: true, warm: false, reason: "local TTS not selected" });
        try { await prewarmLocalTts({ modelId: local.id }); return json(res, 200, { ok: true, warm: true }); }
        catch (e) { return json(res, 200, { ok: false, warm: false, reason: String(e?.message ?? e) }); }
      }
      case "/voice/tts/cloud-probe": {
        cachedCloud = await probeCloudTts({ modelOverride: body.model });
        return json(res, 200, { ok: true, supported: cachedCloud.supported, reason: cachedCloud.reason ?? null, latencyMs: cachedCloud.latencyMs });
      }
      case "/voice/tts/clear-cache": clearLocalCache(); return json(res, 200, { ok: true });
      default: return json(res, 404, { error: "not found" });
    }
  } catch (e) {
    return json(res, e.status ?? 400, { ok: false, error: e.message });
  }
}
