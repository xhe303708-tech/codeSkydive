# Lane 10 — Windows overhaul GUI bench harness

Deterministic offline test assets, a local video portal, shared evidence/abort/recording helpers,
and three live GUI bench drivers. All bulk perception is local (UIA read-only, OCR, luma sig,
pixel diff). **Zero external LLM/TTS API calls**; `--llm-turns` defaults to 0 and any model locate
hook is injected by the Coordinator, never hardcoded here.

## Layout

| Path | Purpose |
|---|---|
| `2048-harness.html` | Self-contained seeded 4×4 2048 game (mirrors `lib/2048-ref.mjs`). `?seed=N`, arrows + WASD, `Board: [16 ints]` line, New Game / Undo buttons. |
| `lib/2048-ref.mjs` | Pure deterministic reference engine: mulberry32, move/spawn/serialization, greedy heuristic. |
| `video-portal/` | Local portal UI: `index.html`, `app.js`, `styles.css`, `media/` (real `.webm` + `manifest.json`). |
| `lib/bench-evidence.mjs` | Run dir, `timeline.jsonl`, `misses.jsonl` (Lane 9 SFT schema), clean/crosshair PNGs, S3 aggregates. |
| `lib/abort-guard.mjs` | Esc polling + non-test cursor-jump abort; fake-reader seam; test-driven cursor moves exempt for a settle window. |
| `lib/recording-client.mjs` | NativeClient proxy: times calls, records timeline, enforces anti-cheat (no URL/file open). |
| `lib/helper.mjs` | Spawn this runner's own isolated helper on a private pipe; never touches the user's default pipe. |
| `lib/bench-runner.mjs` | Shared start/teardown: focus session end → reset → close client → kill helper. |
| `lib/portal-server.mjs` | Loopback static server with HTTP 206 Range support, port 0. |
| `lib/png-tile.mjs` | 2×2 contact-sheet tiler, luma diff / changed-fraction (reuses read-only `src/executor/native/png.js`). |
| `lib/observe.mjs` | Signature settle polling, board-line parser, board match. |
| `lib/watch.mjs` | Spaced frame capture, motion scores, contact-sheet save. |
| `lib/desktop-lnk.mjs` | Backward-compat shim over `gui-launch.mjs`. |
| `lib/gui-launch.mjs` | Shared pure-GUI launcher: Progman/WorkerW finder, `.lnk` create, marker-matched PIDs/windows, parent chain, address-bar keyboard navigation, nearest-mark snap. |
| `lib/video-flow.mjs` | Per-portal 10-checkpoint video flow (popup, search, card, motion, pause, resume, fullscreen/Esc). |
| `lib/calc-problems.mjs` | Calculator problem mix + tolerant display parser + tolerance comparison. |
| `lib/calc-locate.mjs` | AutomationId candidates + UIA result-label parser. |
| `bench-calculator.mjs` | Calculator physical-click bench. |
| `bench-2048.mjs` | 2048 bench, profile `board`. |
| `bench-video-gui.mjs` | Video watch bench, profile `watch`. |
| `generate-videos.mjs` | Headless Edge generator producing the real `.webm` clips (the only headless browser script). |

## Generate media (run once)

```
node scripts/win-overhaul/generate-videos.mjs [--count 3] [--duration 14] [--out <dir>]
```

Writes 640×360 VP8 `.webm` clips (~12–18 s, distinct moving patterns + visible scene counter) and
`media/manifest.json`. Edge: `C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`.

## Live bench drivers (Coordinator runs; subagent does not)

Environment: `OSD_BENCH_HELPER_EXE` — path to the built native helper. Default
`%TEMP%\osd-cargo-target\release\codeskydive-native.exe`. Each driver spawns its own isolated
helper on a private `\\.\pipe\osd-bench-<pid>-<rand>` and kills it in `finally`.

### Calculator

```
node scripts/win-overhaul/bench-calculator.mjs \
  [--max-problems 100] [--seed 42] [--llm-turns 0] [--app calculator] [--pipe <name>]
```

Mix: 30 integer +-×÷, 20 decimal, 15 chains, 10 special (√, 1/x, x², ±, x²), 10 backspace
corrections, 10 memory (`MC`, `a M+`, `C`, `b M+`, `MR` → `a+b`), 5 large chains. Pure-mouse: every
input is a physical `click`; no `key`/`type`/UIA-Invoke. Buttons resolve through the UIA `element` op
by AutomationId, snapping to the nearest SoM mark; the display is read back UIA-only (`CalculatorResults`),
never OCR. A startup sanity probe (`7 × 8 = 56`) runs before the loop. One retry per mismatch; max
consecutive ineffective clicks capped at 5. Title-bar drag every 10 problems, resize drag every 15.

Report paths: `thresholds.{minProblems,minPhysicalClicks,firstHitTarget,zeroRetryTarget,
finalPassTarget,maxIneffectiveClicksCap}`, `antiCheat.{uiaInvokeButtonClicks,
calculatorKeyOrTypeOps,nonSendInputClickOps,openUrlCalls}`, rates `firstTryHitRate`,
`zeroRetryPassRate`, `finalPassRate`, `firstClickHitRate`, `counters.physicalButtonClicks`.

### 2048 (profile `board`)

```
node scripts/win-overhaul/bench-2048.mjs \
  [--seed 42] [--phase1-keys 100] [--games 3] [--min-moves 300] \
  [--new-games 15] [--drags 5] [--llm-turns 0] [--app msedge]
```

The isolated Edge instance is launched by physically double-clicking a desktop `.lnk` (no `open`/CDP
op); the harness `file://` URL is typed into the address bar with physical unicode input + Enter.
Phase 1 replays 100 deterministic PRNG directions against the reference engine (unmoved keys are still
sent and compared); per-key latency p50/p95 recorded. Phase 2 exercises New Game clicks (fresh frame
per click) and title-bar drags. Phase 3 completes ≥3 greedy games or ≥300 moves, with per-game
summaries. Cleanup kills only marker-matched PIDs and removes the desktop shortcut.

### Video (profile `watch`)

```
node scripts/win-overhaul/bench-video-gui.mjs \
  [--portal local|both] [--watch-seconds 20] [--marker <run-id>] [--llm-turns 0] [--url <public>]
```

`--portal both` (default) runs the bundled local portal (target 10/10 checkpoints) and public
Bilibili (target ≥9/10) sequentially, each in its own isolated Edge instance. The browser launches
from a run-specific desktop `.lnk` (pure-GUI double-click, no open_app/CDP navigation); the URL is
typed in the address bar. Per-portal checkpoints: `shortcut-created`, `lnk-double-click-launch`,
`address-bar-keyboard-url`, `portal-popup-closed`, `search-or-category-executed`, `card-clicked`,
`video-playing-pixels`, `pause-freezes`, `resume-and-watch`, `fullscreen-and-esc`. Watch samples local
UIA/OCR/pixel-motion facts only; no external vision call. Per-portal reports are written to
`report-local.json` / `report-bilibili.json`; the combined `report.json` carries both `portals` and
`checkpoints`. Cleanup kills only marker-matched PIDs and deletes the `.lnk`.

Report anti-cheat: `antiCheat.{openAppUrlCalls,shellStartCount,cdpNavigateCalls,nonSendInputInputOps}`;
thresholds `thresholds.{localCheckpointsTarget,bilibiliCheckpointsTarget}`.

## Offline tests

```
node --test test/win-gui-harness.test.js test/win-sota-metrics.test.js
```

Covers: 2048 determinism/move legality and harness-vs-reference PRNG byte-match, evidence percentile +
rate math and idempotent finalize, luma diff, manifest schema, display/board OCR parsers, greedy
legality, a memory-aware Calculator state machine validating every generated problem across 5 seeds,
AutomationId candidates and result-label parsing, Progman `ax` parser, recording-client anti-cheat,
2×2 quadrant colors, zero-LLM local grounding labels, efficiency aggregates, and abort-guard
busy-drag / Esc / post-action jump triggers.

## Coordinator-side dependencies

- Built native helper reachable at `OSD_BENCH_HELPER_EXE` (or the default `%TEMP%` path).
- The 2048 harness HTML and portal are opened in the target browser; multi-process browsers must be
  resolved by a window whose owning process matches `app` (`resolve` by title/AUMID, or pass the
  owning pid through the resolver).
- No external model endpoint, API key, or network route is referenced by any driver.
