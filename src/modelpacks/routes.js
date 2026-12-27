// HTTP routes for local model packs, mounted by Main in `src/http.js` after the `/voice/` dispatch.
//
//   GET  /local-packs                         catalog + install state + progress + settings
//   POST /local-packs/install   {id}          start a download (`local-maiui-2b` or `runtime-llama`)
//   POST /local-packs/cancel    {id}          stop a download, keep the kept `.part` (paused)
//   POST /local-packs/remove    {id, includeRuntime?}  delete an installed pack; freed bytes reported
//   GET  /local-packs/settings                current persisted settings
//   POST /local-packs/settings  {validated}   update settings (storage dir, mirror mode, idle
//                                             minutes, planning mode, local grounding/monitor,
//                                             replay cache, optional custom local endpoint)
//   POST /local-packs/release                 release the loaded local model now (free VRAM)
//
// Auth is applied upstream (`authorizeHttp`); this handler only rejects a non-loopback Origin,
// enforces JSON request bodies, and validates pack ids / settings. The handler returns true once it
// owned the request, so Main can mount it with a one-line `if (localPacksRoute(...)) return;`.
import { readJsonObject, RequestBodyError } from "../http-body.js";
import { catalogEntry } from "./catalog.js";
import { SettingsError } from "./manager.js";

const PACK_IDS = ["local-maiui-2b", "runtime-llama"];

function json(res, code, value) {
  res.writeHead(code, { "content-type": "application/json" });
  res.end(JSON.stringify(value));
}

function jsonType(req) {
  const ct = String(req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
  return ct;
}

/**
 * @returns {Promise<boolean>} true when the request matched a `/local-packs` route.
 */
export async function localPacksRoute(req, res, url, manager) {
  if (!url.pathname.startsWith("/local-packs")) return false;

  // The service is loopback-only: a browser page reaching across from another origin is refused.
  const origin = req.headers.origin;
  if (origin && !/^(http:\/\/127\.0\.0\.1|http:\/\/localhost)/.test(origin)) {
    json(res, 403, { error: "local_origin" });
    return true;
  }

  try {
    if (url.pathname === "/local-packs" && req.method === "GET") {
      json(res, 200, manager.list()); return true;
    }
    if (url.pathname === "/local-packs/settings" && req.method === "GET") {
      json(res, 200, { settings: manager.settings() }); return true;
    }

    if (req.method !== "POST") { json(res, 404, { error: "not found" }); return true; }

    // A POST carrying a body must declare JSON; an empty body is still accepted.
    const declared = jsonType(req);
    if (declared && declared !== "application/json") { json(res, 415, { error: "unsupported_media_type" }); return true; }

    switch (url.pathname) {
      case "/local-packs/settings": {
        const body = await readJsonObject(req);
        json(res, 200, { settings: manager.updateSettings(body) });
        return true;
      }
      case "/local-packs/install": {
        const body = await readJsonObject(req);
        const id = String(body.id ?? "");
        if (!PACK_IDS.includes(id) || !catalogEntry(id)) throw new SettingsError(400, `unknown pack: ${id}`);
        manager.install(id);
        json(res, 200, manager.list());
        return true;
      }
      case "/local-packs/cancel": {
        const body = await readJsonObject(req);
        manager.cancel(String(body.id ?? ""));
        json(res, 200, manager.list());
        return true;
      }
      case "/local-packs/remove": {
        const body = await readJsonObject(req);
        const id = String(body.id ?? "");
        if (!PACK_IDS.includes(id)) throw new SettingsError(400, `unknown pack: ${id}`);
        manager.remove(id, body.includeRuntime === true);
        json(res, 200, manager.list());
        return true;
      }
      case "/local-packs/release": {
        manager.stop();
        json(res, 200, manager.list());
        return true;
      }
      default:
        json(res, 404, { error: "not found" });
        return true;
    }
  } catch (e) {
    if (e instanceof RequestBodyError) { json(res, e.status, { error: e.code }); return true; }
    const status = e instanceof SettingsError ? e.status : 400;
    json(res, status, { error: e.message });
    return true;
  }
}
