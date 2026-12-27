// Public surface for the local-first perception/policy subsystem. Perception, matching, privacy
// gating, convention calibration, zoom ladder, local model client, DCC policy and replay cache. All
// external dependencies are injected at call time; nothing here performs a real network or provider
// call by itself.
export { normalizeText, levenshtein, similarity, detectSpatialHint, matchLocalText } from "./text-match.js";
export { perceiveLocally, iou } from "./perceive.js";
export { verifyClickOutcome, changedRatio } from "./verify.js";
export { inspectPrivacy, isPasswordManager, looksCredentialPrompt, escapeUntrusted } from "./privacy-guard.js";
export {
  calibrateConvention, fromModel, toModel, markerPixels, encodePng, writeConventionCache,
  CONVENTION_NAMES, ledgerHasRoom,
} from "./convention-ruler.js";
export { localZoomInLadder, mapCropPoint, samePoint } from "./zoom-in.js";
export { callLocalModel, parseCoordinate, parseToolCalls, parseToolBlock, parseGroundingAnswer, describeModel } from "./maiui-client.js";
export { createDccPolicy, buildErrorSummary, MODES } from "./dcc.js";
export { ReplayCache, replayKey, instructionHash, anchorFingerprint } from "./replay-cache.js";
