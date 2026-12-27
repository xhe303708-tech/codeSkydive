# Voice loop latency: trace, fixes and measurements (2026-12-26)

Scope: `src/agent/**`, `src/voice/**`, `src/action-speed.js` on Windows. The HUD/app, native helper,
executor, engine and `src/screentext.js` belong to other owners. No live audio, network model call or UAC
prompt was used for this work; evidence comes from the local service log and run traces, and validation
uses deterministic offline tests with fakes.

## 1. Path traced

1. Voice key / continuous microphone: HUD captures 16 kHz PCM and streams it to `WS /voice/stream?model=<id>`
   (`src/voice/routes.js`, `src/voice/models.js`, `src/voice/worker.js`).
2. Partial ASR text: `POST /agent/early` (`src/agent/early.js`) opens an app named at the head of a take
   while the user is still speaking, and logs `voice early: opened …`.
3. Final ASR text: HUD `DeliverVoice` → optional `POST /agent/intent` (`INTENT_PROMPT` + rewrite model call,
   `src/agent/intent.js` / `src/agent/run-intent.js`) → `POST /agent`.
4. `RunManager.start` (`src/agent/runs.js`) builds/caches settings and brain, then `AgentRun.start/loop`
   (`src/agent/loop.js`): preflight health RPC → optional screen description → `brain.turn` (`src/agent/chat.js`,
   streaming SSE) → tool calls execute as each call's JSON completes → verify/judge (`src/agent/verify.js`,
   `src/agent/judge.js`) → final event / HUD response.

## 2. Evidence from local logs and traces (no secrets)

Logs inspected read-only under `%LOCALAPPDATA%\codeSkydive`:
`codeskydive.log` (UTC timestamps), `traces/index.jsonl`, `traces/2026-12-26/*.jsonl`,
`service-host.log`, `native.log`, `app-settings.json`. Config showed `agent.provider = "cs"` with model
`gpt-6.3-astra` (remote relay), local engine `local:x-asr-zh-en`, `VoiceRewrite = true`,
`ActionSpeed = balanced`.

| Local time (UTC+8) | Evidence | Finding |
|---|---|---|
| 18:28:13–18:28:49 | `voice: first words … 615 ms after speech began`; `agent intent instruction by model 4875ms (rewritten)`; later `intent … 6751ms`, `7702ms`; `fallback 8015ms (check failed: … timeout)` | Intent model call dominated the gap after ASR; older timeout was 8 s, then 2.2 s, always ending in an aborted check on this remote provider. |
| 18:30:01–18:30:10 | `first words … 614 ms`; `agent intent … by model 6751ms (rewritten)` | A successful intent+rewrite turn cost ~6.7 s before the run. |
| 18:32:45–18:33:02 | `status planning` 10:32:45.845Z; `intent instruction by fallback 2214ms (aborted due to timeout)` 10:32:46.012Z; `tool started open_app` 10:32:50.330Z; trace `183245-548fe666…`: turn 1 `input 4989`, `sent_ms 3939`, `first_token_ms 3940`; turn 2 `4544 ms`; turn 4 interrupted; turn 5 `9547 ms`; run `27304 ms` | The take `嗯，打开浏览器` started with filler, so the app's own direct-action regex missed it: 2.2 s intent wait plus a 3.9 s model turn to repeat an open. |
| 18:49:43–18:49:51 | service start 10:49:27.642Z; `speech began` 10:49:43.698Z; `voice: model x-asr-zh-en loaded` 10:49:45.571Z; `first words … 2085 ms after speech began` 10:49:45.783Z; `voice early: opened msedge … in 232 ms` 10:49:46.121Z; `status planning` 10:49:46.497Z; trace `184946-83c08072…` turn 1 `ms 5115`, `first_token_ms 5114`, `input 5090` | The ASR worker loaded lazily on the first take (~1.6–1.9 s while speaking), then a pure "open browser" still paid a 5.1 s planner turn after early open had already succeeded. |
| 18:51:11–18:52:35 | `speech began` 10:51:11.847Z; `first words … 517 ms`; `voice early: opened msedge … in 42 ms`; `status planning` 10:51:15.500Z; `tool started open_app` 10:51:20.112Z, `observe` 10:51:24.230Z, `open_app` 10:51:30.742Z, `press_key` 10:51:34.986Z; trace `185115-a34126b0…`: turns `4619/4104/5932/4235 ms`, then 60 s idle turn ending `HTTP 504` at 10:52:35.952Z (`toolless` planning after a 60 s timeout); `open_app` failed with `spawn msedge ENOENT` / `spawn explorer.exe ENOENT` | Trailing task correctly needs the planner, but each remote turn costs 4–6 s; one hung turn waited the full 60 s provider timeout. The `spawn … ENOENT` failures are executor/native-owned. |
| 19:19:07–19:19:27 | `status planning` 11:19:07.905Z; `observe` 11:19:12.446Z (141 ms); `click` 11:19:16.559Z (108 ms); turn 3 ends 11:19:21.369Z; check `observe` 11:19:21.370–21.532Z; `verdict` 11:19:26.937Z; `final` 11:19:26.940Z; trace `191907-f027cb17…`: turn 1 `4530 ms` (`input 5890`), turn 2 `3940 ms` (`input 6895`, `bytes 37580`), turn 3 `4620 ms` | Normal single-click task = 3 planner turns plus a separate judge round trip. Judge latency after the planner's final answer was **5.4–5.6 s**; the verdict request also carried the full tool schema list. |
| 19:30:05–19:30:12 | `speech began` 11:30:05.217Z; `first words … 716 ms`; `voice early: opened msedge … in 117 ms` 11:30:06.855Z; `status planning` 11:30:07.799Z; trace `193007-ac7e54df…` turn 1 `ms 4497`, `input 6654`, `first_token_ms 4497`, `bytes 36699` | Pure open command was already done at 19:30:06.855, yet final arrived at 19:30:12.298: **4.50 s** spent on a model turn to say the app was open. |
| `traces/index.jsonl` | `548fe666…` 27.3 s / 5 turns; `83c08072…` 5.1 s / 1 turn; `a34126b0…` 80.5 s / 5 turns error; `f027cb17…` 19.0 s / 3 turns; `ac7e54df…` 4.5 s / 1 turn | Aggregate confirms per-turn remote TTFB (~4 s) and repeated no-op open turns dominate; tool execution itself was 30–500 ms. |

Config/startup notes: `app-settings.json` had `SpeechEngine = "local:x-asr-zh-en"`; no server-side
preload existed, so every service restart (the log shows many restarts between 20:36 and 20:56 local, and
several earlier) made the next take pay model load. `preflightFor` performed a new `health` RPC before every
run (2.5 s failure budget), and `Engine.act` awaited `preGlideBeforeClick` for every planner click
(balanced 170–300 ms + 25 ms; deliberate 240–380 ms + 60 ms); mark clicks in `run-tools.js` slept the same
`planPreGlide` duration. The research report at `docs/research/dsh-cua-rc5-analysis.md` P1/P8 matches this.

## 3. Changes made

### `src/action-speed.js`
- Added `approachOnly(engine, app, point, speed?)`: records `lastPoints`, returns `{ ms, dist, waitMs: 0 }`,
  and never sleeps. The visual cursor glide is now a hint, not a gate on click dispatch.
- `preGlideBeforeClick(engine, app, point, sig, { wait = true } = {})`: `wait` is opt-in for the old
  synchronized behavior; callers (engine) pass `{ wait: false }` to update `lastPoints` and abort-check with
  zero sleep. Default `wait: true` keeps existing direct callers/tests compatible.
- `run-tools.js` mark-click path no longer sleeps `planPreGlide().ms` before dispatching `x.click`; it still
  emits the approach hint and checks abort. This removes 170–300+ ms per mark click (balanced).

### Intent gate (`src/agent/local-intent.js` new, `run-intent.js`, `intent.js`, `http.js`, `run-planner.js`, `chat.js`)
- Deterministic `localDirectIntent()` fast path for clear bilingual imperatives (action verb + object, after
  leading filler and politeness, e.g. `嗯，打开浏览器`, `um, open Notepad`, `can you click …`). Applied on
  `POST /agent/intent` (`options.local: true`); returns `{instruction:true, reason:"direct command",
  by:"fastpath"}` (plus unchanged `text` when `rewrite` is on) in ~0 ms. Non-imperatives, statements,
  negations and questions still go to the model; direct callers without `options.local` keep the old path.
- `DEFAULT_INTENT_TIMEOUT_MS` lowered from 2200 to **1600 ms** (inside the apps' 2 s client wait; env
  `CODESKYDIVE_INTENT_TIMEOUT_MS` overrides, invalid values fall back). A timeout was previously always
  followed by accepting the take via fallback anyway.
- `RunPlanner.intentBrain` skips building/calling the model when `chat.js` recorded a recent first token
  slower than `INTENT_SLOW_MS` (1200 ms) for the same base URL + model (5 min TTL, in-memory), logging
  `agent: intent check skipped …`; the take falls back to accepted immediately instead of burning the budget.
- `RunIntent` cools the model down for 15 s after a fallback caused by a real brain (`modelCooldownUntil`),
  so a failing/slow intent model is not retried for every take; filler/echo/voice commands/fast path still
  answer without it.
- `ChatBrain.turn` records first-token latency for completed and stalled (≥1 s) turns; recording is
  memory-only, capped at 32 entries.

### Early voice / pure-open run (`early.js`, `fast-open.js` new, `runs.js`)
- `leadApp`/`openOnlyApp` strip leading interjections (`嗯，`, `um, `) and trailing English courtesy
  (`please`, `thanks`, `now`), so filler-prefixed "open browser" still opens early.
- `openOnlyApp` returns the app only when the whole take is `open <app>` (optionally polite/tail words);
  a trailing task, URL, search or correction returns null.
- `RunManager.start`: when `context.early` was claimed and `openOnlyApp` matches that app and no run is in
  progress, `fastOpenRun` completes with no model, no preflight and no extra native call: 0 turns,
  localized `已打开 <name>。` / `Opened <name>.`, thread message saved, `final` + `status done` published on
  the next tick by run id. Trailing tasks still go to the planner with the stronger early-opened note
  (`Already done while the user was speaking: … was opened … Do not open it again; go on with the rest.`).

### Agent run / preflight / judge (`loop.js`, `preflight.js`, `verify.js`, `run-planner.js`)
- `AgentRun.start` emits `status planning` synchronously at run creation (before waiting for a previous
  run to settle, preflight or screen capture), so the HUD gets immediate accept feedback.
- `screen()` now starts concurrently with preflight (preflight still gates the planner model; a failed
  preflight never calls the model).
- Run-relative milestones `status_ms`, `first_token_ms`, `first_tool_ms`, `first_step_ms` are collected,
  logged at finish as `agent <id> timing status=… first_token=… first_tool=… first_step=… total=…ms`, and
  included as `timings` in `result` and the `final` event.
- `preflightFor`: successful readiness is cached per live helper client for **15 s** (WeakMap; failure is
  never cached; platform checked). Only a cache miss or known-bad state does the health RPC.
- Speculative verdict prefetch for remote planners: `RunPlanner` marks remote ChatBrains
  `concurrentJudge: true` (local single-slot models stay sequential). After a tool turn, `AgentRun.loop`
  calls `Verifier.prefetch(judge)`, which runs the usual `lookNow` and judge request in parallel with the
  planner's next turn. When the next turn answers without new tool calls, `review()` consumes the result;
  otherwise the new tool call/stop/steer aborts it and restores counters/observations. Verdict parsing,
  NOT DONE push-back, max verdicts and language handling are unchanged. Judge requests now omit tool
  schemas (`tools`/`toolChoice`), since tools are never callable there.

### ASR preload and voice timing (`voice/models.js`, `voice/routes.js`)
- `VoiceModels` schedules `warmConfigured()` 2.5 s after construction (unref'd timer, cleared in `stop()`):
  reads `app-settings.json` beside the voice dir, and if `SpeechEngine = "local:<id>"` names an installed
  fixed-key model (no hotword reload key), calls `ready(id)` in the background. The first take then reuses
  the warm worker. Hotword-capable models, non-local engines and `preload: false` are left on demand.
- `voiceUpgrade` logs `voice: take done … after speech began`, `voice: final text … after speech began`, and
  `voice: model ready … after N ms` (when >250 ms) without logging transcript text, complementing the
  existing speech-began / first-words / early-open timing lines.

## 4. Expected/measured impact

| Change | Baseline evidence | Expected saving |
|---|---|---|
| EarlyOnlyRun for pure open | 19:30 run: early open 11:30:06.855Z, final 11:30:12.298Z (4.50 s model turn) | Final becomes ~immediate after `POST /agent` (<10 ms + thread save); ~4.4–4.5 s per pure open take. |
| ASR preload | cold loads 10:32:42.041Z (1.59 s after speech), 10:49:45.571Z (1.87 s after speech) vs warm first words 517/716 ms | ~1.0–1.4 s on the first take after a service start. |
| Intent fast path + timeout/skip/cooldown | 10:32:46.012Z fallback 2214 ms; 18:28 model calls 4.9–7.7 s; remote provider TTFB ~4 s | Direct/filler-prefixed commands: ~2.2 s → ~0 ms. Non-direct takes on a proven-slow provider: ~1.6–2.2 s → ~0 ms; first slow call bounded at 1.6 s instead of 2.2 s. |
| Planning status + concurrent screen/preflight + cached preflight | status came only after preflight and screen; health RPC every run (2.5 s worst-case budget) | HUD feedback immediate; up to 2.5 s (health timeout) + screen wait (macOS) removed from first feedback; one RPC skipped within 15 s. |
| Non-blocking glide (mark clicks + engine `approachOnly`) | balanced 195–325 ms, deliberate 300–440 ms per click; P1 | 195–440 ms per click off the input critical path; engine now calls `approachOnly` and updated approach-glide test passes. |
| Judge prefetch (remote planner) | 19:19 run: final answer 11:19:21.369Z → verdict 11:19:26.937Z (5.57 s), judge call 5.4 s after 162 ms look | Overlaps ~4.6 s planner turn; expected judge wait reduced to near zero when the next turn is the final answer (net ~4–5 s on changed-app tasks). |
| Smaller judge prompt | trace judge request included full tool schemas | Fewer prompt tokens/time on judge request; exact ms not measured offline. |

Aggregate for the 19:30 pure "打开浏览器" trace (speech 19:30:05.217 → final 19:30:12.298, ~7.08 s):
warm ASR (~0.5–0.7 s to first words, final on endpoint) + early open (~0.1 s) + fast-open final (<0.01 s)
should land around 2–3 s including the HUD's endpoint wait, versus 7.08 s before (remaining time is ASR
endpoint and HUD/app round trips, not `src/agent`).

## 5. Validation

New deterministic offline tests (no network/API/audio; fake workers/brains only):

- `test/voice-loop-intent.test.js` — local imperative fast-path acceptance/rejection, timeout env/default,
  HTTP `/agent/intent` fastpath with no model call and rewrite text, model-path compatibility without
  `options.local`, failed-model cooldown (no second request), recent-first-token skip of a slow provider.
- `test/voice-loop-early.test.js` — filler-tolerant `leadApp`, pure-open predicate vs trailing tasks,
  localized answer, `EarlyActions` early open with filler prefix, `RunManager` EarlyOnlyRun with 0 planner
  calls + published `final`/`status done` + thread messages, trailing task still hits planner with the early
  note.
- `test/voice-loop-pipeline.test.js` — synchronous planning status and concurrent screen/preflight,
  preflight failure still blocks the model, cached readiness (success only), `approachOnly`/`{wait:false}`
  no sleep, speculative verdict reuse + discard rollback, and an in-flight overlap test proving the judge
  and planner turn 2 run together and the verdict event fires once.
- `test/voice-loop-asr.test.js` — `warmConfigured` preloads the saved fixed-key local engine with the fake
  worker, reuses it for the next `ready()`, and skips non-local engines/`preload:false`.

Focused run after the changes: 105 tests pass / 0 fail across the four new files plus existing `intent`,
`intent-join`, `early`, `preflight`, `run-planner`, `judge`, `verify`, `verify-self-look`,
`verify-live-look`, `verify-act-first`, `voice`, `voicecmd`, `agent`, `agent-http`, `action-speed` and
`perf-pipeline` tests under `node --test`. `test/approach-glide.test.js` was subsequently updated by the
team to the non-blocking assertion (`steps[0].at - approaches[0].at < 80`, immediate dispatch); the updated
file plus all four new `voice-loop` files pass together **24/24** (qa-perf rerun: 24/24 in 525 ms; this
workstream rerun: 24/24 in 668 ms). Latest full `node test/run.js` run recorded by qa-perf (23:44 local):
1189 tests, 1174 pass, 8 fail, 7 skipped. The remaining failures (`cdp.test.js`,
`local-grounding-bridge.test.js`, `mcp-compact.test.js`, `native-backend.test.js`, `perm-grants.test.js`
×2, `perf-pipeline.test.js:111` expecting `[35u64, 50, 60]` in `native-win/src/input/verify.rs` after the
verify sampling change, and `win-browser-offer.test.js:17` expecting `bool Held =>` in HUD source) are in
engine/executor, permission-broker, native and HUD/C# areas being edited by other owners, not in the owned
files above. No live service restart, audio capture, or model call was performed by this workstream.

## 6. Files changed

- `src/action-speed.js` — `approachOnly`, `preGlideBeforeClick(..., { wait:false })`.
- `src/agent/local-intent.js` (new) — deterministic imperative classifier.
- `src/agent/intent.js` — 1.6 s default timeout + env override.
- `src/agent/chat.js` — recent first-token latency tracking (memory only).
- `src/agent/run-planner.js` — skip slow intent provider, mark remote ChatBrains `concurrentJudge`.
- `src/agent/run-intent.js` — fastpath wiring, 15 s failed-model cooldown, `options.local`.
- `src/agent/http.js` — pass `local: true` to `runs.intent` (one-line; lead notified).
- `src/agent/early.js` — filler-tolerant lead, courtesy tail, `openOnlyApp`.
- `src/agent/fast-open.js` (new) — localized no-model pure-open run.
- `src/agent/runs.js` — EarlyOnlyRun routing in `start`.
- `src/agent/loop.js` — immediate planning status, concurrent screen/preflight, timing milestones,
  prefetch kick/discard hooks.
- `src/agent/verify.js` — speculative verdict prefetch/rollback, shared `applyVerdict`, judge prompt
  without tool schemas, `judgeOf` dynamic signal.
- `src/agent/preflight.js` — 15 s per-client cached successful readiness.
- `src/agent/run-tools.js` — mark-click pre-glide no longer sleeps.
- `src/voice/models.js` — startup preload of configured fixed-key local ASR engine.
- `src/voice/routes.js` — take-done/final-text/model-ready timing log lines.
- `test/voice-loop-intent.test.js`, `test/voice-loop-early.test.js`, `test/voice-loop-pipeline.test.js`,
  `test/voice-loop-asr.test.js` (new).
- `docs/research/voice-loop-latency-2026-12-26.md` (this file).

## 7. Remaining risks / other owners

- **Engine P1 switched**: click-native updated `src/engine.js` to emit `onApproach` without awaiting its HUD
  work and to call `approachOnly` (no glide sleep); mark clicks use the fast path in `run-tools.js`.
  `test/approach-glide.test.js` was updated by the team to the non-blocking assertion and passes (4/4).
- **Remote provider floor**: `cs` still has ~4–6 s per-turn first-token latency and can return HTTP 504
  after 60 s. No automatic fallback-to-local or first-token stall cutoff was added (provider choice/stall
  policy is config/planner-owned); a hung first turn still waits for the provider timeout.
- **Speculative judge**: only enabled for remote ChatBrains; it relies on the gateway serving the judge and
  planner requests concurrently. On a gateway that serializes them, the judge may occupy the server before
  the planner's next turn (no worse in total, possibly different ordering). The prefetched lookNow runs
  right after the tool turn rather than after the planner's final answer, so the screenshot is one planner
  turn earlier; verdict logic/NOT DONE handling is unchanged and abort/rollback is tested with fakes.
- **Heuristic fast paths**: `localDirectIntent` and `openOnlyApp` are intentionally conservative string
  rules; misses fall back to the existing intent/planner path. `fastOpenRun` only triggers when early open
  actually claimed an app and no run is active; it does not replace opening for typed commands or when an
  early open failed.
- **ASR preload**: warms only fixed-key local engines read from `app-settings.json` at startup; engines
  hotword-reloading per take, hotword-capable models, or a later Settings change still load on demand
  (`POST /voice/models/load`). The worker still unloads after 10 minutes idle, so the next take after a long
  gap loads again. `VoiceModels` preload was tested only with the fake worker, not the sherpa-onnx native
  addon.
- **Outside this workstream**: C# HUD `EarlyVoice.Settle` final round-trip, `IsDirectAction`, direct UI
  event coalescing, TTS/telemetry timing, ASR endpoint silence (`rule2MinTrailingSilence` = 1.0 s in
  `voice/worker.js`, left unchanged for recognition accuracy), `spawn msedge/explorer.exe ENOENT` in
  `open_app`, and native helper prewarm/health cost. These remain with HUD/native/executor owners.
