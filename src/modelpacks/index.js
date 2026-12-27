// Public surface for the local model-pack subsystem: catalog, resumable download, llama-server
// lifecycle, manager, and the HTTP route. Main (`src/http.js`, `src/agent/loop.js`) wires these in;
// tests inject all external dependencies, so nothing here performs a real network or process call on
// its own.
export {
  MAIUI_PACK, RUNTIME_PACK, GH_MIRRORS, catalogEntries, catalogEntry, packTotalBytes,
  githubReleaseUrl, githubMirrorUrls,
} from "./catalog.js";
export { downloadFile, DownloadError, partBytes } from "./download.js";
export {
  startLlamaServer, idleReleaseTimer, precheckVram, buildServerArgs, freePort,
  DEFAULT_CONTEXT, DEFAULT_IMAGE_MIN_TOKENS, DEFAULT_IMAGE_MAX_TOKENS,
} from "./llama-server.js";
export { ModelPackManager, SettingsError, validatedSettings, DEFAULT_SETTINGS } from "./manager.js";
export { localPacksRoute } from "./routes.js";
export { makeRuntimeExtractImpl, resolveLlamaRelease, pickBackendPlans } from "./runtime-pack.js";
export { getPackManager, defaultPacksSettingsFile } from "./instance.js";
