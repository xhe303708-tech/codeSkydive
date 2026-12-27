// Action speed: how quickly codeSkydive glides its cursor and clicks/types (OpenAI Skydive's
// "Deliberate / Balanced / Fast"). It never changes model speed. The setting lives in AppPrefs
// (`app-settings.json`, PascalCase `ActionSpeed`); C# reads it via AppPrefs and Node reads the
// same file here so changing it takes effect on the very next action without restarting the service.
// Keep glideMsForDistance's formula identical to AgentCursorMotion.GlideMs (app-win) so the C#
// cursor lands on target in lockstep with Node's pre-click wait.
import fs from "node:fs";
import path from "node:path";
import { platform } from "./platform/index.js";
import { checkAbort, sleep } from "./abort.js";

export const ACTION_SPEEDS = ["deliberate", "balanced", "fast"];

export const PROFILES = Object.freeze({
  deliberate: Object.freeze({
    speed: "deliberate", glideBaseMs: 200, glidePerPx: 0.28, glideMinMs: 240, glideMaxMs: 380,
    preGlideExtraMs: 60, typeChunkChars: 5, typePauseMs: 190,
  }),
  balanced: Object.freeze({
    speed: "balanced", glideBaseMs: 130, glidePerPx: 0.16, glideMinMs: 170, glideMaxMs: 300,
    preGlideExtraMs: 25, typeChunkChars: null, typePauseMs: 0,
  }),
  fast: Object.freeze({
    speed: "fast", glideBaseMs: 80, glidePerPx: 0.09, glideMinMs: 105, glideMaxMs: 190,
    preGlideExtraMs: 15, typeChunkChars: 24, typePauseMs: 0,
  }),
});

export function normalizeActionSpeed(value) {
  const v = typeof value === "string" ? value.trim().toLowerCase() : "";
  return ACTION_SPEEDS.includes(v) ? v : "balanced";
}

export const actionSpeedProfile = (speed) => PROFILES[normalizeActionSpeed(speed)];

export function glideMsForDistance(distancePx, speed = "balanced", scale = 1) {
  const p = actionSpeedProfile(speed);
  const dip = Math.max(0, Number(distancePx) || 0) / Math.max(1, Number(scale) || 1);
  return Math.round(Math.min(p.glideMaxMs, Math.max(p.glideMinMs, p.glideBaseMs + p.glidePerPx * dip)));
}

export function preGlideMsFor(distancePx, speed = "balanced", scale = 1) {
  return glideMsForDistance(distancePx, speed, scale) + actionSpeedProfile(speed).preGlideExtraMs;
}

const cache = new Map(); // file path -> { mtimeMs, size, speed }

export function readActionSpeed({ stateDir = null, fsImpl = fs, env = process.env } = {}) {
  const override = env.CODESKYDIVE_LOG_DIR || env.OPENSKYDIVE_LOG_DIR;
  const dir = stateDir || (override && override.trim()) || platform.stateDir();
  const file = path.join(dir, "app-settings.json");
  try {
    const st = fsImpl.statSync(file);
    const hit = cache.get(file);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.speed;
    const parsed = JSON.parse(fsImpl.readFileSync(file, "utf8"));
    const speed = normalizeActionSpeed(parsed?.ActionSpeed);
    cache.set(file, { mtimeMs: st.mtimeMs, size: st.size, speed });
    return speed;
  } catch {
    return "balanced";
  }
}

/**
 * Distance- and Action-speed-aware pre-click wait, keeping lastPoints in sync so C# cursor glide
 * and Node click dispatch stay in lockstep. (Pre-position hints go via opt-in hooks.onApproach only.)
 */
// Shared pre-glide timing for planner clicks and mark clicks. When the cursor already sits on
// the target (prev exists and <12 DIP away), C# skips gliding (<10px), so only a tiny settle is needed.
export function planPreGlide(engine, app, point) {
  const prev = engine?.lastPoints?.get(app) ?? null;
  const dist = prev && Array.isArray(point) && point.length >= 2 && Number.isFinite(prev[0]) && Number.isFinite(prev[1])
    ? Math.hypot(point[0] - prev[0], point[1] - prev[1]) : 0;
  if (engine && Array.isArray(point) && point.length >= 2) (engine.lastPoints ??= new Map()).set(app, point);
  const ms = prev && dist < 12 ? 24 : preGlideMsFor(dist, readActionSpeed());
  return { ms, dist };
}

/**
 * Visual-only pre-click approach: records the target (so the cursor animation starts there and
 * the next click stays coherent) and returns the suggested animation duration. Never sleeps:
 * callers that dispatch input should use this (or preGlideBeforeClick with { wait: false }) so
 * the cursor glide is a hint, not a gate on the click. `ms` is what the C# cursor uses for its
 * own animation; the next action may begin before it finishes.
 */
export function approachOnly(engine, app, point, speed = readActionSpeed()) {
  const prev = engine?.lastPoints?.get(app) ?? null;
  const dist = prev && Array.isArray(point) && point.length >= 2 && Number.isFinite(prev[0]) && Number.isFinite(prev[1])
    ? Math.hypot(point[0] - prev[0], point[1] - prev[1]) : 0;
  if (engine && Array.isArray(point) && point.length >= 2) (engine.lastPoints ??= new Map()).set(app, point);
  return { ms: prev && dist < 12 ? 24 : preGlideMsFor(dist, speed), dist, waitMs: 0 };
}

// `wait` is the opt-in synchronized mode (old callers and tests keep it as the default).
// The run path passes { wait: false }: input dispatches immediately and the cursor animation
// catches up on its own (DSH's static/reduced-motion mode never holds input for drawing).
export async function preGlideBeforeClick(engine, app, point, sig, { wait = true } = {}) {
  const { ms } = planPreGlide(engine, app, point);
  if (wait && Array.isArray(point) && point.length >= 2) await sleep(ms, sig);
  checkAbort(sig);
}

export function clearActionSpeedCache() {
  cache.clear();
}
