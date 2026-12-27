# QA & performance baseline — 2026-12-26 (Windows repair)

Independent QA snapshot taken while other agents were editing the working tree. All times below are
UTC in trace/log evidence unless marked **local** (host is UTC+8); the trace folder `2026-12-26`
covers local 2026-12-26, i.e. 2026-12-25T16:00Z through 2026-12-26T16:00Z.

## 1. Snapshot and scope

- Repo: `codeSkydive-main`, branch `main`, HEAD `ee11d52` (2026-12-25).
- Node v25.9.0, npm 11.12.1. No UAC, live pointer input, network/API calls, audio, or production files touched by qa-perf.
- Working tree was very large and moving: at 23:33 local `git status --porcelain=v1` had 799 entries
  (670 modified tracked files); at 23:42 local, 815 entries (816 soon after). Status fingerprints (SHA-256 of porcelain output):
  `19a9b2b2…` at start, `3112f392c9a8edf9e417f680f8f34890854fa09717da314be9a73fb40e4e0025` at 23:42;
  a third full unit run was taken at 23:44 local after the latest fixes (§3).
- Concurrent production edits observed during QA (mtime local): `intent.js` 23:36:15, `run-intent.js` 23:36:31,
  `action-speed.js` 23:38:38, `verify.js` 23:39:28, `loop.js` 23:39:39, `engine.js` 23:40:12, `native.js` 23:40:26,
  `early.js` 23:41:20, HUD C# files 23:39–23:42. Treat any single failure below as a snapshot finding and re-run.
- codeSkydive was not running when QA began (no service/helper process, only DSH CUA helpers). The last exit
  was a clean quit at **21:01:22 local**: `crash.log` has app pid 50980 `quit stack:` at 21:01:22.227 and
  `exit code 0 — quit requested` at 21:01:22.317; `codeskydive.log` pid 31864 loaded the ASR model at
  13:01:18.996Z and released it / closed native at 13:01:22.262Z–.263Z.

## 2. Exact commands used

```powershell
node test/run.js                                              # full offline unit suite (baseline and rerun)
node --test --test-reporter=spec test/approach-glide.test.js  # isolated repeat of the new red test
node scripts/qa-trace-audit.mjs --day 2026-12-26 --runs       # read-only trace/log audit
node scripts/qa-trace-audit.mjs --day 2026-12-26 --json       # machine-readable form
node scripts/qa-perf-smoke.mjs                                # safe offline bench/test subset + microbenchmarks
node bench/service-overhead.js                                # existing synthetic service benchmark (offline)
```

## 3. Offline unit suite baseline

Initial run at 23:33 local (before the 15 qa-perf tests were added): **1154 tests, 1141 pass, 6 fail,
7 skipped, duration 7794.5 ms, wall 7920 ms, exit 1**. Rerun at 23:41 local with QA tests and other agents'
new tests: **1187 tests, 1173 pass, 7 fail, 7 skipped, duration 7556.5 ms, wall 7685 ms, exit 1**.
Third run at 23:44 local, after `test/approach-glide.test.js` was updated to the non-blocking glide:
**1189 tests, 1174 pass, 8 fail, 7 skipped, duration 7311.1 ms, wall 7467 ms, exit 1**. The failing files are
`cdp`, `local-grounding-bridge`, `mcp-compact`, `native-backend`, `perm-grants` (×2), plus two new
source-contract failures: `test/perf-pipeline.test.js:111` (PERF-6 expects `[35u64, 50, 60]` in
`native-win/src/input/verify.rs`, which changed with the post-action routing/sampling edit) and
`test/win-browser-offer.test.js:17` (expects `bool Held =>` in the HUD app source, which changed with the HUD
edits). Each needs its owner to decide whether the source or the contract test is authoritative.

Six failures were present in both runs:

| Failing test | Observed | Assessment |
|---|---|---|
| `test/cdp.test.js:108` (`:119`) | `cursor.exe without CDP fell through to helper 2 !== 1` | Click/CDP routing change vs stale expectation; inspect `test/cdp.test.js:108-121` vs current native executor. |
| `test/local-grounding-bridge.test.js:126` | `TypeError: this.x.frame is not a function` at `src/engine.js:175` (`locate_click`) | Fake executor lacks `frame()` now that `locate_click` fetches a frame; fix fixture or add a fallback. |
| `test/mcp-compact.test.js:62` | actual `{format:'jpeg',maxWidth:640,quality:0.72}`, expected without `quality` | Production added a quality opt-in; test expectation is stale. |
| `test/native-backend.test.js:64` | call log `['click','typetarget','idle_state','type','reset']` vs expected without `idle_state` | New physical-first guard (`input-guard.js`) is visible to the helper log; update expectation or isolate the guard. |
| `test/perm-grants.test.js:163` and `:210` | `Cannot read properties of undefined (reading 'approval_id')` at `:181`, `:222` | **Test isolation leak**, not a production bug: the broker is built without `policyDir`, so it reads the real host file `%LOCALAPPDATA%\codeSkydive\execution-permission.json`, whose mode is `allow-all`; `{kind:"shell"}` is allowed immediately and never becomes pending. Inject a temp policy dir / env in the test. |

One new failure appeared in the 23:41 rerun (3/3 isolated repeats, deterministic), and was resolved at 23:42:53
when the test owner updated `test/approach-glide.test.js` to expect the visual-only glide:

| Failing test | Observed | Assessment |
|---|---|---|
| `test/approach-glide.test.js:20` (`:41`) | `pre-glide window respected (0 ms)`; actual 0, expected ≥130 ms | `src/engine.js:110-118` now emits the approach hint and clicks immediately without awaiting `preGlideBeforeClick`. The test now asserts `steps[0].at - approaches[0].at < 80` and immediate dispatch; focused rerun of approach-glide + the four `voice-loop-*` test files passed 24/24 in 525 ms, and approach-glide passes in the 23:44 suite run. Not a QA-owned file (QA owns only `test/qa-perf-*`, `scripts/qa-*`, this report). |

Transient observation: one full run at 23:39–23:40 stalled >60 s in `test/native-concurrent.test.js` while
`src/executor/native.js` was being rewritten (mtime 23:40:26). Isolated rerun after the edit finished passed
2/2 in 476 ms; the suite-wide rerun at 23:41 also passed it. No persistent hang was reproduced.

Slowest passing baseline tests (from the spec reporter): `a delegated run fails soon when its agent
disconnects for good` 5032 ms, `open_app with a file not there yet waits…` 4567 ms, `eight holders started
at once never overlap` 2693 ms, `while a realtime planner runs, speech goes…` 2589 ms, `a dropped connection
is retried and the turn completes` 2062 ms; the remaining tests are mostly <100 ms. No other hang was seen.

## 4. Trace and log evidence around 2026-12-26

Source tool: `node scripts/qa-trace-audit.mjs --day 2026-12-26 --runs` (read-only; prints no instructions,
tool arguments, or raw error notes). Evidence directory: `%LOCALAPPDATA%\codeSkydive\traces\2026-12-26\`
(42 run files, 0 parse errors) and `%LOCALAPPDATA%\codeSkydive\codeskydive.log`.

### 4.1 Whole-day numbers

| Metric | n | p50 | p90 | max | mean |
|---|---:|---:|---:|---:|---:|
| Run duration (ms) — 42 runs (17 ok, 24 final not-ok, 1 missing final) | 42 | 27,298 | 80,453 | 114,481 | 32,196 |
| run_start → first tool started | 25 | 6,121 | 7,071 | 25,975 | 6,664 |
| run_start → first step/approach | 23 | 9,138 | 16,439 | 37,993 | 11,133 |
| Turn `first_token_ms` | 136 | 5,089 | 9,143 | 43,642 | 6,236 |
| Turn `ms` | 136 | 5,090 | 9,145 | 43,645 | 6,238 |
| Tool `ms` (done/failed) | 111 | 212 | 743 | 15,877 | 905 |
| Voice: `first words` after speech began (log) | 80 | 278 | 1,138 | 2,650 | 510 |
| Voice: speech-began offset into take (log) | 80 | 45 | 1,096 | 2,710 | 297 |
| Voice early open latency (log) | 11 | 25 | 232 | 319 | 79 |

- **Tool execution is not the bottleneck** (p50 212 ms, p90 743 ms). Model turns and the intent rewrite are.
- 36 tool failures: **25 `permission: elevated` (msedge.exe)** (25 of 36 failures), 4 `open_app` URL/page
  verification failures (`no page for it appeared`, e.g. 15.6 s in one call), 5 other `error:` results, 2 other failures.
- Intent timings in the timing log (slow calls ≥100 ms): `model` n=10, 3,597–7,775 ms, p50 4,875, p90 7,702,
  mean 5,500; `fallback` n=5, 8,000 / 8,004 / 8,013 / 8,015 ms and one 2,214 ms — all in the incident
  session's service pid 33448 except the 2,214 ms one (pid 16000). 25 other fallback calls cost 0–1 ms
  ("no model to check with").
- Stacked voice→action example (run `95077eee`, service pid 33448): `voice: speech began` 09:33:43.348Z →
  `first words` 09:33:43.865Z (+517 ms) → `intent … by model 6518ms (rewritten)` 09:33:52.784Z (8.92 s after
  first words) → click tool started 09:33:59.102Z (+6.32 s) → click `step` 09:33:59.440Z. That is **15.24 s
  from first words to first click tool, 15.58 s to the click step**, of which 6.5 s is the intent rewrite
  and 6.3 s the planner turn. Across the incident session, `first words → next tool` after a slow intent
  call was 13.89, 15.24, 19.57 and 23.91 s; `intent done → next tool started` was 2.71–13.02 s (14 samples,
  p50 ≈ 7.1 s).

### 4.2 Stalls (largest event gaps; `--gap-ms 1500`)

| Gap | Window (UTC) | Between | Run / trace |
|---:|---|---|---|
| 60,402 ms | 10:51:15–10:52:35 | `planning → turn` | `a34126b0` (`185115-…jsonl`) ended in HTTP 504 after a 60 s gateway wait |
| 43,642 ms | 09:32:41–09:33:25 | `planning → tool started (open_app)` | `95077eee` (`173224-…jsonl`): first-token/planning wait; that run later loses its final event |
| 39,141 ms | 23:40:22–23:41:01 (Dec 25 UTC / local Dec 26 07:40) | `planning → thinking` | `c911ceb4` during provider retry (`retrying` statuses) |
| 27,411 ms | 09:31:38–09:32:05 | `turn → final` | `99c90e8b` (verdict/verify step before final) |
| 18,383 ms | 23:39:29–23:39:47 (Dec 25 UTC) | `retrying → turn` | `bcc2c409` after four retry backoffs and HTTP 502 |
| 15,877 ms / 15,340 ms | 09:26:11 / 09:27:42 | `acting → tool failed (open_app)` | `f9293f5e` / `60115a36`: slow open_app verification |

### 4.3 Missing terminal event and HUD state

- **One run has no `final` and no terminal status**: `%LOCALAPPDATA%\codeSkydive\traces\2026-12-26\173224-95077eee-dd36-4606-9518-bc93004cab8a.jsonl`, lines 39–41: `verdict` at 09:34:15.597Z, then `status planning "verifying"` and `status planning "turn 8"` at 09:34:15.598Z — and the file ends. `codeskydive.log` pid 33448's last line is the same `status planning` at 09:34:15.598Z; unlike clean shutdowns it has no `modelpacks: local model released (stopped)` / `native: closed`. The next service pid 16000 starts at 10:30:33Z (~56 min later). This is an abrupt service death mid-run: no final/terminal event can be emitted, so a subscriber is left in planning unless it detects the dead run.
- **Back-to-back planning states are real in the server stream**: 192 `status planning` events in 42 runs, **25 adjacent planning→planning pairs in 14 runs, longest burst 3** (2026-12-25 folder: 8 pairs). Deterministic offline reproduction: `test/qa-perf-events.test.js` QA-EVENTS-2 emits `… verdict | status:planning(verifying) | status:planning(turn 3) | turn …`; root sources at snapshot: `src/agent/loop.js:192` (`status("planning", \`turn ${turn}\`)`), `:244` (`status("planning","verifying")` before `continue`), `:101` (`status planning steered`), `:259` (`wrapping up`).
- HUD side (inspected read-only; being actively edited by another agent at 23:39–23:42): pre-edit `HudModel.Note` appended each distinct Activity string to `transcript` (`HudModel.cs`), and `HudModel.Events.cs:52-58` called `Note(Activity)` for every status; `Finish` and `DismissOutput` did not clear `transcript`, only `Begin` did. That matches a popover holding several `规划中 …` rows plus the final reply. At the end of this snapshot `HudModel.cs:284` delegates to `HudTranscript.Note` and `HudModel.Events.cs:60` suppresses `Note` for bare planning/thinking/acting changes; `HudModel.Watch.cs` polls `/health` and ends a missing run after 2 lost polls and a silent service after 8 polls (4 s timer → ~8 s / ~32 s). These edits are not yet built/live-verified by QA.

## 5. Top risks, prioritized

1. **P0 — turn latency dominates**: p50 first token 5.1 s, p90 9.1 s, max 43.6 s; verdict passes add 6–15 s gaps. Voice is slow mostly because a steer waits for an intent rewrite (3.6–7.8 s observed; old fallback pinned at 8 s) and then a full planner turn. Working tree now sets the intent timeout to 1,600 ms (`src/agent/intent.js:57-61`), adds a 15 s fallback cooldown (`src/agent/run-intent.js:10,40-49`) and a local fast path; QA-INTENT tests pass against the new code, but live latency is unmeasured.
2. **P0 — abrupt service death leaves a run in planning** (trace `95077eee` above). Without a terminal event, the HUD depends on `/health` reconciliation (`HudModel.Watch.cs` in progress) or user Stop; any regression there shows a stuck `规划中`.
3. **P1 — duplicate planning rows**: server emits adjacent planning statuses (25 pairs/day) and the HUD historically appended each as a separate transcript row. Coalesce at the source and/or replace the last planning row in the HUD; keep one row per run for a plain progress update.
4. **P1 — clicks that fail are mostly elevation**: 25 of 36 tool failures are `permission: elevated (msedge.exe)`. The retry/safety paths (needs-focus → idle-guard → one auto retry; user-busy final; type physical-first fallback; reads retry only) are covered green by QA-CLICK-1..6, but an elevated Edge cannot be driven without the admin channel and a 15 s `open_app` verification failure adds a costly detour.
5. **P1 — plan pacing is not wired**: `planBatches` / `validateBatch` / `batchLimit` in `src/agent/pacing.js` have no import anywhere under `src/` (only tests import them). Trace 2026-12-25 run `33bfcceb` contains single turns with 15 and 17 `click` calls (all other days' turns had ≤1 tool call). No enforced cap on blind/targeted clicks per unobserved turn today.
6. **P2 — event hygiene**: `src/agent/early.js:118` publishes the early-open `step` without `run_id`; `RunManager.publish` (`src/agent/runs.js`) then logs `agent undefined step` (seen 11:30:06.854Z in `codeskydive.log`). HUD treats it as a global step; it is not attributable to a run.
7. **P2 — test hygiene**: `test/perm-grants.test.js` reads the host's real `execution-permission.json` (currently `allow-all`); `approach-glide.test.js` was updated to the non-blocking glide and now passes; remaining contract failures are `perf-pipeline.test.js:111` (verify.rs), `win-browser-offer.test.js:17` (HUD source), and `cdp`/`mcp-compact`/`native-backend`/`local-grounding-bridge` expectations lagging production edits.

## 6. Benchmark inventory and safe offline subset

| Entry point | Nature | Run by QA? |
|---|---|---|
| `bench/service-overhead.js` (`npm run bench:service`) | Synthetic service CPU/round-trip benchmark; no GUI/helper/model/network | **Yes** — 699 ms wall, exit 0 |
| `bench/public.js` (`npm run bench`), `bench/compare/run.js`, `bench/scoreboard.js` | Live macOS GUI benchmark suite + scoreboard/docs/charts writers | No (live apps, rewrites docs) |
| `scripts/win-overhaul/bench-calculator.mjs`, `bench-2048.mjs`, `bench-video-gui.mjs` | Live Windows GUI bench drivers; isolated helper + real pointer/browser (needs built helper, `OSD_BENCH_HELPER_EXE`) | No (live GUI) |
| `scripts/win-overhaul/main-verify-gates.mjs` | Offline static gate: protected-file SHA manifest, source suffix/≤300 lines, ISCC availability | No (not run here; static gate) |
| `bench/windows-grounding/test-bench.mjs` and `test-import-misses.mjs`, `test-sota-sft.mjs` | Offline synthetic grounding/SFT self-tests; temp dirs only | No (out of scope; documented offline) |
| `bench/compare-video/*`, `bench/asr*`, `bench/voice/*`, `bench/tokens/*`, `bench/cost/*`, `bench/skylight/*`, `bench/site*.js`, `bench/readme*.js` | Live/recorded app or model-API runs, media capture, site/doc generation | No (live/API or writes docs) |
| `test/perf-pipeline.test.js`, `test/p0-speed-pipeline.test.js`, `test/action-speed.test.js`, `test/input-guard.test.js`, `test/canvas-click.test.js` | Offline unit/perf tests | **Yes**, via `scripts/qa-perf-smoke.mjs` |

`node bench/service-overhead.js` results (host under concurrent load): helper JSON-lines parser 4 MB line
4.9 ms, 8 MB 7.8 ms, 16 MB 16.6 ms; 40-row Calculator AX 3,502→611 chars (83% smaller); observe payload
bytes 8,722 (compatible+raw AX) → 1,484 (compatible+compact AX) → 860 (compact output+compact AX);
Runtime `act` element click 17: 0.019 ms/call without HUD resolution, 0.021 ms/call with it (helper lookups
0→1 `elementCentre`/call, 0 `windowFrame`/call).

`node scripts/qa-perf-smoke.mjs` on the final tree: **9 files, 45/45 tests pass, 0 fail**, per-file wall ms:
perf-pipeline 440, p0-speed-pipeline 603, action-speed 139, input-guard 118, canvas-click 778,
qa-perf-click-retry 182, qa-perf-events 770, qa-perf-intent 2,085, qa-perf-pacing 738. Microbenchmarks
(best of 3): planBatches 30k mixed steps 6.18 ms (4.85 M steps/s); RunLog.publish 50k events × 8 subscribers
270.47 ms (184,861 events/s); ToolCallAccumulator 20k single-char fragments 16.33 ms (1.225 M adds/s);
acceptRewrite+joinTakes 50k×2 5.94 ms; glideMsForDistance 100k 2.8 ms.

## 7. New QA-owned artifacts (no production edits)

| File | Lines | Purpose |
|---|---:|---|
| `test/qa-perf-events.test.js` | 197 | Cross-module RunManager/AgentRun/RunLog contract: single final, terminal status last, replay completeness, planner failure/stop idempotence, steering, repeated NOT DONE verdicts. 4 tests. |
| `test/qa-perf-intent.test.js` | 97 | Early-open zero-model path; ChatBrain AbortSignal prompt cancellation before headers and mid-SSE; classifyIntent budget/fail-open. 3 tests. |
| `test/qa-perf-click-retry.test.js` | 128 | NativeExecutor: needs-focus one-shot auto retry with bound window/size, busy/user-busy non-interference, physical-first type with background fallback, reads retry once / inputs never retry. 6 tests. |
| `test/qa-perf-pacing.test.js` | 108 | AgentRun turn through real ActionScheduler/Lanes: same-app serialization + order, cross-app overlap, one reset per touched app; planBatches partition/limit/blocker invariants. 2 tests. |
| `scripts/qa-trace-audit.mjs` | 246 | Read-only trace/log audit (days, closure, planning pairs, latency stats, gaps, voice/intent log timings); never prints words, args, or raw notes. |
| `scripts/qa-perf-smoke.mjs` | 151 | Offline perf/QA test subset with per-file wall time + microbenchmarks; `--json` supported. |

All 15 new tests pass in both the full suite rerun and the isolated smoke run at snapshot end.

## 8. Prioritized acceptance checks for final merged verification

1. **Unit suite green and stable**: run `node test/run.js` twice; expect exit 0 with all tests passing.
   Specifically re-check the 8 failures in the 23:44 run (§3): fix test isolation in `perm-grants` (temp
   `policyDir`), update stale assertions (`cdp`, `mcp-compact`, `native-backend`, `local-grounding-bridge`,
   `perf-pipeline:111`, `win-browser-offer:17`) or their production regressions.
2. **QA smoke green**: `node scripts/qa-perf-smoke.mjs` exits 0 (45/45), including the 15 QA tests; QA-INTENT-3
   must stay under ~1.6 s + margin and QA-CLICK-6 must keep input actions at one attempt.
3. **Missing-terminal recovery (live)**: start a run, kill the service mid-run, observe the HUD: it must leave
   `规划中` within the WatchRun bound (target ≤8 s if the service returns with no run, ≤32 s if unreachable),
   show exactly one final/error line, and never leave old planning rows after dismiss/new task/reopen.
4. **HUD stale/duplicate rows (visual, with DSH behind the bar)**: reproduce the reported popover scenario:
   one run should show one progress row (updates in place, not `规划中…`, `规划中`, `规划中` appended), one
   final reply row (`浏览器已打开。`/actual reply), and none after dismissal or a new task. Verify SSE reconnect
   replay (`?run_id=`/Last-Event-ID) cannot duplicate or resurrect a finished run's rows.
5. **Voice latency (live, same provider)**: from first recognized words, intent verdict ≤1.7 s (not 3.6–8 s),
   intent→first tool step ≤~8 s for a simple command, total first words→first click ideally ≤10 s; confirm
   no `fallback 8xxx ms` lines appear for a healthy provider and early `open <app>` stays <350 ms.
6. **Click reliability (live, non-elevated app)**: drive a normal app through a click/type turn: zero
   `permission: elevated` failures, no duplicated click after a transient `needs-focus`/`ConnectionLost`,
   and a busy user/game is deferred with a clear message. For elevated msedge, verify either the admin
   channel succeeds or the failure is explicit and quick (no 15 s `open_app` verification stall).
7. **Plan pacing decision**: confirm whether `pacing.js` should be wired into RunToolbox/AgentRun; if yes,
   a turn with >2 targeted clicks or blind coordinates must pause for re-observation. If no, remove/annotate
   the dead helpers so traces with 15–17 clicks in one turn (run `33bfcceb`) are an accepted design.
8. **No payload/secret leakage**: keep `qa-trace-audit.mjs` output free of instruction/tool-arg/error-note text;
   do not commit state logs, traces, or `%LOCALAPPDATA%` files.

## 9. Limitations

- This is a moving-tree snapshot, not a final merged verification; several files changed after the logs were
  produced by the user's incident session (notably the intent/timeout path and HUD sources), and the new HUD
  code was not compiled or exercised through live UI by QA. The 15 QA tests cover offline invariants only.
- Live voice/model latency depends on the upstream provider; trace/log numbers quantify the observed
  incident and the host state, not a controlled benchmark of the final build.
