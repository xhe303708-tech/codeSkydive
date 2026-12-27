# codeSkydive Windows repair — final merge closeout (2026-12-26/27)

Five parallel lanes (DSH rc.5 research, HUD UX, voice/agent loop, click/native, QA/perf) audited the
user's reported symptoms: slow voice operation, missed clicks, laggy HUD expansion and an expanded
`输出` card stuck over the app with stale `规划中…` / `规划中` rows. This note records the merged result.

Primary lane reports:

- `docs/research/dsh-cua-rc5-analysis.md` — read-only study of installed DeepSeek Harness 0.3.0-rc.5
  (`@deepseek-ai/dsh-cua`, `dsh-cua-windows`, `dsh-computer-use`, `dsh-cua-animations`); architecture only,
  no vendor assets, visuals or copy were copied.
- `docs/research/voice-loop-latency-2026-12-26.md`
- `docs/research/click-native-fix-2026-12-26.md`
- `docs/research/hud-latency-fix-2026-12-26.md`
- `docs/research/qa-baseline-2026-12-26.md`

## Root causes fixed

| Symptom | Root cause | Fix |
|---|---|---|
| Push-to-talk took 2+ s before any action | C# awaited `/agent/intent` rewrite with a 2 s network timeout on every non-direct take; the model's intent call was 4–8 s in logs | Push-to-talk submits immediately after local early settle; local `VoiceCommands.cs` handles spoken feedback; C# no longer waits for rewrite/intent. Server fast-accepts clear imperatives by deterministic `localDirectIntent` (`by:"fastpath"`, 0 ms). |
| Pure "打开浏览器/记事本" waited for the LLM after the app was already open | `EarlyActions` opened the app during speech, then `/agent` still ran a 4.5 s planner turn | `fastOpenRun` / `openOnlyApp` finish pure-open takes with 0 model turns and no extra native call. Follow-up tasks still go to the planner with the already-opened note. |
| First voice take paid ASR load | Local ASR worker was lazy-loaded only after the user started speaking | `VoiceModels` preloads the fixed-key local engine saved in `app-settings.json` 2.5 s after service start; verified in the live service log (`model x-asr-zh-en loaded`), 10 s after start and before any take. |
| Every click waited 170–440 ms before dispatch | `Engine.act` awaited `preGlideBeforeClick`; `RunToolbox` mark clicks slept; element-click HUD hints awaited extra helper RPC | `approachOnly` records the target and emits an animation hint without sleeping; Engine click/approach hints are fire-and-forget; mark clicks no longer sleep. |
| Slow/unsafe verification | Locks were held while waiting for user idle and post-click visuals; verify used slow PrintWindow samples | User-activity wait moved before the gesture lock/gate; post-click `LateVerify` runs after locks release; physical clicks use fast screen BitBlt sampling, background clicks use PrintWindow; UIA replies are dispatch evidence only, never false confirmation. |
| Missed clicks / clicks landing on the wrong UI | Stale SoM mark IDs were resolved against a newer frame; auto-route foreground session leaked; helper blindly sent input while another window covered the point; WGC returned a cached old frame | Marks are bound to `capture_id` plus window origin; stale captures and unknown marks fail with "observe again"; UIA marks are re-grounded by name/type/box; OCR marks follow window moves. Auto-started focus sessions restore previous foreground on `reset`; explicit sessions survive. Before button-down, physical input verifies cursor, foreground owner pid and `WindowFromPoint` owner pid; own-card cover waits ≤320 ms for dodge, other covers refuse instead of clicking. WGC `read_seq`/`seq` freshness added. |
| Wrong click coordinates in cropped/downscaled frames / CDP | Token scale/width mix-ups; `measured()` used source size instead of rendered image size; per-click WMI CDP probes | `click-ops.js` centralises token binding and CDP scale; mark/crop/source dimensions are carried consistently; CDP probes are backgrounded, gated to Chromium images and negatively cached for 120 s. |
| Local-first grounding was unfinished | `locateLocalFirst` existed but was not called by Engine | `Engine.act` `locate_click` runs local UIA/OCR matching first, refuses cloud on privacy/local-only policy errors, uses local mark/point directly, and only falls back to `vision.locate` on a local miss. |
| HUD expanded `输出` popup never left / showed stale planning noise | `OutputOpen` was in `Held`, so it never expired; hover/foreground reset the countdown; `Begin` added a `规划中…` row and each SSE lifecycle status added another | Transcript hygiene folds trailing ellipses/punctuation and dedupes adjacent rows; bare lifecycle words stay in the capsule only; transcript is bounded to 80 rows. Expanded transcripts get an independent idle grace (`max(10 s, MessageSeconds)`, capped 60 s) **checked before hover/focus**, then collapse even if the pointer rests on the card. Deactivation and bar hide collapse it. Explicit pointer/wheel/key/activation `Touch()` restarts the grace. |
| HUD expansion jank | Quick menu animated dependent `Grid.Height` and recreated a clip geometry on every `LayoutUpdated`; per-event full view/measure/refresh; RunBadge repositioned on every token | Height/clip animations removed; GPU-only opacity/translate/scale; one HWND resize; cached measured DIP size; latest-wins `ScheduleRefresh`; board only refreshes when dirty; RunBadge only transitions on visibility change; OutputFloat coalesces resizes and only rebuilds transcript rows on key change. |
| Stale run state stuck at "规划中" | Run identity was weak; missing finals from a dead service were only detected by the 4 s health poll (8–16 s/32 s) | `runGeneration` guards stale steering/completions; `IsMine` rejects unkeyed/stale-run events once bound. 1 s run watch probes `/health` immediately after 4 s of SSE silence: active run stays, missing run ends after 2 consecutive probes, silent service after 8; legacy `/health` without `agent.active_run` never falsely ends a run. |
| Planner verification added a full extra round trip | Judge request ran only after the planner's answer | Remote ChatBrains may prefetch look+judge in parallel with the planner's next turn; a new tool call/steer/finish aborts and rolls back the speculation. Judge requests carry no tool schemas. Set `CODESKYDIVE_SPECULATIVE_JUDGE=0` to disable prefetch. Local single-slot models stay sequential. |

Additional DSH-aligned changes: `status planning` is emitted synchronously before preflight/screen;
preflight is cached per live helper client for 15 s; a failed preflight still never calls the model;
HUD dodges the result card on approach events before physical input; overlay timers/refresh are
coalesced rather than driven per token.

## Final verification (2026-12-27 00:00–00:04 CST)

| Gate | Result |
|---|---|
| Full Node suite `node test/run.js` (with live service running) | **1209 tests, 1202 passed, 0 failed, 7 skipped** (macOS-only), exit 0, 7.6 s |
| QA offline smoke `node scripts/qa-perf-smoke.mjs` | **45/45 pass**, 0 fail |
| Focused contract/source suites | 65/65 pass (`win-*`, `click-native-*`, `voice-loop-*`, `perf-pipeline`, etc.) |
| Rust helper `cargo test` | **76 passed, 0 failed** (isolated target dir) |
| Rust release helper | built cleanly (2 pre-existing warnings); 1,271,808 bytes; SHA-256 `153d9726f3af2179ae7f129bbba4f5e2d0ae269441e7b398f2072af8dcacf502` |
| HUD pure-logic self-test (`HudSelfTest.cs` via temp harness) | **117 passed, 0 failed** |
| WinUI Release build | **0 errors**, 43 warnings (existing nullable/CsWinRT warnings) |
| WinUI publish | 545 files, 225.3 MB; DLL SHA-256 `deba3d14ad1d57e3bae554519572555d1a72f0043900638ce014895eb7506b4f` |
| Changed code files >300 lines | none (all edited/new JS/RS/CS files ≤300 lines) |
| Test-isolation fixes | `test/perm-grants.test.js` and `test/local-modelpacks.test.js` now use temp policy/settings paths; full suite passes while the live service is running |
| Live intent endpoint | `POST /agent/intent` for `嗯，打开浏览器` → `instruction:true, by:"fastpath"` (0 ms server path, no model call) |
| Live pure-open run | early open Notepad + `/agent` → `turns:0, tool_calls:0, ms:5`, final `已打开 记事本。`; spawned Notepad closed after the check |
| ASR preload | live service log shows `voice: model x-asr-zh-en loaded (transducer)` after startup, before any take |
| Live HUD render | real local `/agent` switch run showed the result card; first screenshots exposed a follow-up geometry/backing bug fixed below |

No external inference/TTS API calls were made in this verification. The existing overhaul API ledger was not
advanced by this work (last recorded total remains 42/60). CUA access to the own app timed out on its
approval prompt; HUD window checks used non-CUA own-window capture and service/API state, not another app's UI.

## Live deployment

- Backup: `%LOCALAPPDATA%\codeSkydive\backups\pre-merge-20261226-235531\` (old installed app, repo build,
  helper, app settings/config copies).
- Updated app deployed identically to `%LOCALAPPDATA%\Programs\codeSkydive\` (desktop shortcut target) and
  `app-win\build\`. The installed app also carries a bundled `service\` fallback (`bin`, `src`, `skills`,
  `node_modules`, manifests) and updated helper, so the desktop shortcut no longer depends on the missing
  old `OpenSkydive-main` checkout.
- `%LOCALAPPDATA%\codeSkydive\app-settings.json` `ServiceHome` now points to the live checkout
  `codeSkydive-main`.
- Updated helper copied to installed app, `%LOCALAPPDATA%\codeSkydive\native\`, repo release target and
  `app-win\build\`.
- Running at closeout: `codeSkydive.exe --background` PID 20984, Node service PID 37284 on
  `127.0.0.1:18790`, updated native helper launched from the installed directory; `/health` returns
  `name=codeskydive`, `provider=cs`, `model=gpt-6.3-astra`, `active_run=null`.

Rollback: restore `codeSkydive.exe`/`codeSkydive.dll` and resources from the backup's `installed-app\` into
`%LOCALAPPDATA%\Programs\codeSkydive\`, restore the helper/config snapshots, and stop/restart the app.

## Residual boundaries (not regressions)

- **Remote planner latency:** `cs` (`gpt-6.3-astra`) remains the dominant wall-time cost: observed first-token
  latency ~4–6 s per turn and a 60 s HTTP 504 on one run. The repair removes deterministic local delays
  (2.2 s intent, 170–440 ms glide, ASR cold load, pure-open model turn, avoidable verifier round trip) but
  cannot make a remote provider answer faster. A faster/local provider remains the next lever.
- **Elevated targets:** Edge/Explorer (High integrity) still require enabling Admin control / UAC; this
  session did not trigger UAC. The helper now fails fast with a clear elevated/covered/focus reason rather
  than silently clicking the wrong place.
- **Non-whole-window click-through:** non-control HUD chrome is still hit-testable. The approach-time
  Dodge and `press_ready` checks prevent silent misses; making all visual chrome `WS_EX_TRANSPARENT` is a
  separate HUD surface change.
- **Cancellation of hung native operations:** the helper's cancellation/quarantine protocol (DSH P7) was not
  added. Post-click visual feedback is bounded (~113–120 ms after locks drop), and a fresh observe is
  authoritative; an operation that hangs inside the helper can still hold its per-process lane until timeout.
- **Speculative judge:** relies on the gateway accepting concurrent calls and may spend extra judge calls on
  multi-action runs; it is remote-only, abort-safe/rolled back and can be disabled with
  `CODESKYDIVE_SPECULATIVE_JUDGE=0`.
- **Voice engine selection:** fixed-key local engines preload; hotword-capable engines still load on the
  first take, and changing the voice engine in Settings takes effect on demand. The local worker still
  unloads after the existing 10 min idle policy.

## Follow-up after user screenshots (2026-12-27 00:05–00:15 CST)

The first closeout left two user-visible gaps; both are now addressed in source and deployed.

### 1. Expanded `输出` card was cut off on the right and had a dark backing rectangle

- **Cause:** `OutputCard.Update` forces an expanded card to `Width = 420 DIP`, but `OutputFloat` capped its
  window at `MaxCardDip = 330 DIP`. The window was sized for 330, the Canvas laid the card out at 420, and
  the last 90 DIP — including the right rounded corner and the close button — were clipped by the HWND.
  The unused 5 DIP padding and rounded corners also exposed the window surface when WinUI's clear
  backdrop fell back to its default dark fill, producing the black rounded box around the white card.
- **Fix:** `OutputCard.MaxCardWidth = 420` is now the single source of truth; `OutputFloat.MaxCardDip`
  derives from it. `OutputFloat` keeps a persistent `ClearBackdrop` instance. A native rounded window
  region (`OutputFloat.Region.cs`, `CreateRoundRectRgn` + `SetWindowRgn` in `HudWin32`) clips the window
  exactly to the visible rounded card on every show/resize/move/DPI path, so even a failed backdrop
  fallback cannot show a dark box or stray pixels outside the card. `test/win-output-card.test.js`
  guards both contracts. WinUI Release build: 0 errors.

### 2. "打开浏览器并且打开四三九九" still fell through to the remote planner

- **Cause:** the early action opened `msedge` during speech, but the trailing site task fell through to
  the model. In the user's earlier trace this took 80+ s and ended in HTTP 504.
- **Fix:** `src/agent/fast-web.js` parses complete browser+site/search takes
  (`打开浏览器并且打开四三九九`, `用浏览器打开4399`, `打开 Chrome 并访问 …`, `…搜索 …`) and runs
  one local `openWeb` call as a normal HUD run with `planning → acting → tool → step → final/done`
  events, no model, no preflight and no planner/tool round trips. It only accepts URLs/domains, known
  site aliases (4399, 百度, 哔哩哔哩, 淘宝, 京东, 知乎, 微博, 抖音, GitHub, …) and explicit search
  queries. Any sentence with a further task (`…然后点击开始`, `…再输入搜索词`, unknown site) is left to
  the planner. A page that is not confirmed by `openWeb` is reported honestly as not confirmed, never
  as success. Tests: `test/voice-loop-fastweb.test.js`; existing planner/early/delegate tests updated
  where the new local path intentionally intercepts simple browser searches.

### Follow-up verification and deployment

- Node full suite: **1209 tests, 1202 passed, 0 failed, 7 skipped**, exit 0 (with the live service running).
- WinUI Release build / publish: **0 errors**, 43 existing warnings; new DLL SHA-256
  `e3b7eaaf193e70a8dbfc8337ed1e7972c218a9df85f82a773087adf2f81e61b4`.
- Restarted deployed app: `codeSkydive.exe --background` PID 38868, Node service PID 36656 on
  `127.0.0.1:18790`; ASR preloaded at 00:12:57 local; `/health` healthy; no visible HUD left behind.
- Installed app at `%LOCALAPPDATA%\Programs\codeSkydive\` and `app-win\build\` carry the new DLL; the
  installed `service\` fallback was re-synced from the repository (`bin`, `src`, `skills`, manifests).
  Backup of the prior build: `%LOCALAPPDATA%\codeSkydive\backups\pre-continue-20261227-001220\`.
- Live browser navigation for the new fast path was not executed during the follow-up to avoid stealing
  foreground from the user's active game; `fastWebPlan`, `fastWebRun`, event ordering and `RunManager`
  integration are covered by offline tests, and `openWeb` itself remains the existing tested path.
- The output-card visual check was deferred for the same reason (the HUD correctly hides while a game
  owns the foreground). The geometry constants, native clip and build are verified; the next non-game
  HUD run should confirm the expanded card now shows its full right edge and close button.

## Further DSH-CUA architecture alignment (2026-12-27 01:10 CST)

The four larger gaps listed above (explicit app/window objects + operation-ID isolation, independent
system/background input modes + approval boundary, native cancel/quarantine, out-of-process animator +
per-Agent connections) were implemented afterward. See `docs/research/dsh-align-closeout-2026-12-27.md`
and the four `dsh-align-*.md` lane reports. Final suite at that closeout: 1263 tests / 1256 passed /
0 failed / 7 skipped; Rust 103 passed; WinUI Release 0 errors; installed app/helper/service updated.

## HUD motion, click-to-fold and browser cursor click (2026-12-27 01:25 CST)

The result card now animates entrance, expand/collapse and dismissal; its fold chevron is always
available and blank card/header areas also toggle fold without breaking transcript text selection.
Local fast-open/fast-web runs now send an approach and virtual click step on the opened browser
window; this is a visual cursor/ripple, not a physical mouse click. See
`docs/research/hud-motion-cursor-click-2026-12-27.md`. Final Node suite: 1267 tests / 1260 passed /
0 failed / 7 skipped; WinUI Release publish 0 errors; installed app and service updated and running.

## Full DSH CUA feedback UI (2026-12-27 01:54 CST)

The primary virtual-pointer path now uses the complete vendored DSH CUA native animator (version
`0.4.0-rc.1`, MIT): DSH's pointer artwork, movement, click pressure/ripple, drag tether, cobalt
target-window border and hint pill, with codeSkydive fallbacks retained. Step events carry the target
HWND/frame, drag destination, click count and hold time; local fast-open/fast-web flows include the
opened browser window. See `docs/research/dsh-cua-ui-port-2026-12-27.md`. Final Node suite: 1272 tests
/ 1265 passed / 0 failed / 7 skipped; WinUI Release publish 0 errors; installed app and service updated.

## Tray click fix and custom tray menu (2026-12-27 02:16 CST)

The tray icon and "Open Command Bar" paths were silently blocked by `QuietMode`/`GameFocusActive`
because both used the automatic-popup guard. Explicit tray actions now bypass that guard and leave
quiet mode, while hotkeys/voice/automatic popups remain suspended in games. The native Win32 menu was
replaced with a themed custom WinUI card (status/version header, primary actions with keycaps,
grouped secondary actions, keyboard navigation, hover/focus states) and Contact Support was removed
from it. See `docs/research/tray-menu-redesign-2026-12-27.md`. Final Node suite: 1277 tests / 1270
passed / 0 failed / 7 skipped; WinUI Release publish 0 errors; installed tray host and registered
icon verified; app/service updated.

## Result card keeps the original instruction (2026-12-27 03:03 CST)

The result card now shows the submitted instruction above its answer (`You: …` / `你：…`) in both
collapsed and expanded states. `HudModel.LastInstruction` is stored on submit and cleared on new
task, dismiss and preview reset. See `docs/research/output-card-prompt-2026-12-27.md`. Final Node
suite: 1278 tests / 1271 passed / 0 failed / 7 skipped; WinUI Release build 0 errors; installed app
and service updated.

## Popup crash, animation lag and dark tray menu (2026-12-27 03:43 CST)

The custom tray menu's `AppWindow.IsShownInSwitchers = false` call threw
`NotImplementedException` before the first show, which terminated the app on right-click; the
screenshot's `打开汽水音乐` menu belonged to the neighbouring SodaMusic tray icon. The unsupported
call was removed from both the tray menu and update banner, the menu open/action paths were
guarded, and the menu was redesigned as a dark compact card with a status header, hotkey keycaps,
the full action set and no Contact Support entry. Tray opens now use the in-place GPU opacity fade
instead of the per-frame `PanelFlight` window movement, and the result card's motion is a GPU
opacity Storyboard with no per-frame `SetWindowPos`. Hidden-desktop verification showed the menu
visible at `300x365` while the test process stayed alive and logged no new tray errors. Node suite:
1280 tests / 1273 passed / 0 failed / 7 skipped; HUD self-test 117/117; WinUI build/publish 0 errors.
See `docs/research/popup-crash-lag-fix-2026-12-27.md`.
