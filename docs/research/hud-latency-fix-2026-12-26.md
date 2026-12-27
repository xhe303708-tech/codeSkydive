# codeSkydive Windows HUD: latency, stale output popup and popup jank fix

Date: 2026-12-26. Scope: `app-win/src/codeSkydive.Win/CommandBar/` (`Hud*.cs`, `Output*.cs`, `Voice*.cs`, `RunBadge.cs`,
`MenuRows.cs`, `TaskBoard.cs`) plus new helper/test files in that folder. No `.resw`, Settings, Shell, JS or Rust files
were edited. The main app was not launched and no live UI/desktop actions were performed. Every edited/new source file
is <= 300 lines.

## Evidence reviewed

- `%LOCALAPPDATA%\codeSkydive\codeskydive.log:1175` (2026-12-26T10:32:46.012Z):
  `agent intent instruction by fallback 2214ms (check failed: The operation was aborted due to timeout)`.
- `%LOCALAPPDATA%\codeSkydive\traces\2026-12-26\193007-ac7e54df-8f1d-4af4-afb2-ef01182329fb.jsonl` lines 2-6:
  one `status planning`, `text` + `final` `"浏览器已在后台打开。"`, `status done`; the HUD added two planning rows of
  its own. Log lines around 10:33 show duplicate `status planning` events (`10:33:03.294` and `.295`).
- `%LOCALAPPDATA%\codeSkydive\app-settings.json`: `VoiceRewrite: true`, `MessageSeconds: 20`, `ResultsAtBar: true`.
- `docs/research/dsh-cua-rc5-analysis.md` sections 2-3 (P2/P3/P4/P8 items folded in below).

## Root causes and fixes

### 1. Push-to-talk paid a full optional rewrite/intent timeout before sending

- Root cause: `HudModel.Voice.cs` `DeliverVoice` treated push-to-talk (`voiceChecksIntent == false`) as "rewrite check":
  with the default `AppPrefs.VoiceRewrite == true` it awaited
  `client.IntentAsync(heard, rewrite: true, vocabulary, timeoutSeconds: 2)` before `Submit`. When the planner model
  was slow the client always burned the 2 s timeout (2.2 s in the log line above) and submitted the original text.
  The `!rewrite` fallback `DeliverPushToTalk` still awaited a service `commandsOnly` intent call (up to 1 s).
- Fix (`HudModel.Voice.cs:129-157`, `HudModel.Speech.cs:42-58`): push-to-talk now calls `DeliverPushToTalk`
  immediately after the local-early settle; it awaits no intent/rewrite HTTP call and submits the heard text as-is.
  Continuous (`voiceChecksIntent == true`) still runs the intent check (including echo filtering) as before.
  Fast paths kept/extended: `IsDirectAction` skips intent for local UI verbs; local feedback commands are matched
  before any network wait; continuous intent timeout stays at 2 s and falls back to the original text.
- New `VoiceCommands.cs`: local port of the STOP/START patterns in `src/agent/voicecmd.js`, so `"别说话了"` /
  `"打开语音反馈"` / `"stop talking"` toggle speech with zero round trips. Parity is checked over a fixed corpus.

### 2. Transcript collected placeholder/status noise: `规划中…`, `规划中`, old answer rows

- Root cause: `HudModel.Begin` added `Loc.T("Bar_Planning")` (`"规划中…"`) to `transcript`, then the server's
  `status planning` handler ran `Note(Loc.Word("Planning"))` (`"规划中"`), which differed by one ellipsis character
  and was appended too. `Note` only skipped exact string equality and allowed 80 rows; `OutputCard.Update` showed
  the last 12. A final answer could duplicate streamed text when punctuation differed. Status `"steered"` also
  overwrote the Steering line with `"规划中 · steered"`.
- Fix:
  - `HudModel.cs:219-228` `Begin` clears the transcript and no longer inserts the planning placeholder (the capsule
    still shows `Activity` live); `HudModel.cs:284` `Note` delegates to `HudTranscript.Note`.
  - `HudTranscript.cs`: `Fold` collapses whitespace, strips trailing ellipsis/period noise and case-folds; `Note`
    replaces a consecutive near-duplicate with the newest wording, ignores blank rows and bounds the list to 80.
  - `HudModel.Events.cs:53-62`: bare lifecycle words (`planning` / `thinking` / `acting` with no detail) update the
    capsule only and do not become transcript rows; `steered` is ignored while the activity is the Steering line;
    detailed status lines (`规划中 · turn 2`) and step rows are still recorded.
  - `OutputCard.cs:229-252`: transcript rows rebuild only when the joined key changes; auto-scroll only when the
    transcript changed or the card just opened (was: `ChangeView` on every update).

### 3. Expanded `输出` card could stay pinned on screen forever ("white popup with stale rows")

- Root causes:
  - `OutputExpiry.Held` included `model.OutputOpen`, and `Tick` reset `since` on hover or foreground focus; an
    expanded transcript therefore never collapsed or expired, even with the cursor parked inside it.
  - Nothing collapsed `OutputOpen` when the main bar was hidden, and the output window had no deactivation handler.
  - `HudModel.StartVoice` set `Phase = Idle` *before* calling `DismissOutput`; `DismissOutput` returns immediately for
    `Idle`, so `OutputOpen` and offer flags were left stale when starting a voice take after a result.
  - `OutputFloat` queued `ResizeForContent` on every model update and rebuilt the card icon every time.
- Fix:
  - `OutputExpiry.cs:71-76`: `Held` again contains only the real holds (non-terminal phase, sign-in/setup/browser
    offer, voice fix), keeping the `bool Held => ... model.OffersBrowser is not null` source contract used by
    `test/win-browser-offer.test.js`. `Touch()` is the only reset for explicit interaction.
  - `OutputExpiry.cs:102-118`: an expanded card always gets its own idle grace, checked before `Held`, hover or
    focus: after `max(10 s, min(60 s, MessageSeconds))` without `Touch()` (pointer press, wheel, key or window
    activation) it collapses via `SetOutputOpen(false)`. Hovering alone no longer pins it open. The compact card
    then follows the normal countdown (hover/foreground pause only applies there, as before).
  - `OutputIdle.cs`: pure `Clamp` / `OpenIdleSeconds` policy (10 s minimum, 60 s maximum).
  - `OutputFloat.cs:95-99`, `202-209`: output-window deactivation collapses the transcript (so a click-away after
    selecting text closes it; compact countdown resumes); pointer/wheel/key handlers call `expiry.Touch()`;
    `QueueResize` coalesces `SizeChanged` / model / Appear resize requests into one dispatcher callback.
  - `HudWindow.cs:137`: `Hide()` calls `Model.SetOutputOpen(false)` so tucking the bar away collapses an expanded
    transcript (the card itself still follows the bar/expiry rules).
  - `HudModel.Voice.cs:24-25`: `StartVoice` calls `DismissOutput()` while the phase is still terminal, clearing
    `OutputOpen`, offers, queued items and speech before listening.
  - `OutputCard.cs:45,194-200` + new `OutputGlyphs.cs`: the phase icon is rebuilt only when `HudPhase` changes.
- Note: with the cursor still resting on the collapsed compact card, hover pause applies (intended read hold); the
  stale expanded transcript no longer persists, and moving the pointer away starts the countdown.

### 4. Per-token refresh and window-operation storm (UI lag / missed clicks)

- Root causes: `HudModel.Notify` fires per SSE event, streamed text delta and ASR partial. `HudView` enqueued a full
  `Refresh` for each (`quickMenu.UpdateSummaries`, `RefreshTasks` allocating and joining ids, mic brushes reset);
  `RunBadge.Sync` called `AppWindow.Show` + `SetWindowPos(SWP_SHOWWINDOW)` for every token even when already visible;
  `HudView.Speaker` reset brushes every time; `HudWindow.TargetPixelSize` re-measured the whole view from every
  badge/output frame query; `TaskBoard.Changed` was never subscribed, so task rows only refreshed incidentally.
- Fix:
  - `HudView.cs:224-226`, `HudView.Refresh.cs:31-46`: `StateChanged` goes through `ScheduleRefresh()` (latest-wins:
    at most one queued refresh); mic levels go through `ScheduleWaveBars()` (one queued wave update);
    `board.Changed` marks tasks dirty and schedules a refresh.
  - `HudView.Refresh.cs:84-93,104`: quick-menu summaries update only when Health / PermissionMode / listening state
    changed; task rows rebuild/update only when the board is dirty (board changes or the 1 s task timer).
  - `HudView.Speaker.cs:11-24`: mic disc/icon brushes swap only when listening state changes.
  - `RunBadge.cs:121-139`: text update is deduped; `AppWindow.Show`, always-on-top and `SetWindowPos` happen only
    on the hidden->visible transition; while visible only a text change can trigger `Place()` (which no-ops unless
    geometry changed). `OnModelChanged` just calls `Sync()`.
  - `HudWindow.Measure.cs` (new) + `HudWindow.cs:269`: cache the view's desired DIP size; invalidate on
    `QueueResizeForContent`, `Show` and `Hide`; `TargetPixelSize()` no longer calls `view.Measure` on every
    badge/output frame query.
  - `OutputFloat.QueueResize` as above.

### 5. Quick-card popup jank: dependent Height animation + per-layout clip allocation

- Root cause: `HudMorphCurve.CardMorph` / `Add` animated `Grid.Height` with
  `EnableDependentAnimation = path == "Height"` (UI-thread layout every frame), and `HudView.Voice` ran another
  `Height` storyboard for section changes; `AttachClip()` hooked `LayoutUpdated` and allocated a new
  `RectangleGeometry` on every layout pass. `onLayoutChanged` -> `ResizeForContent` did synchronous `Measure()` +
  `SetWindowPos` at the same time.
- Fix (`HudView.Voice.cs` rewritten, `HudMorphCurve.cs`): transitions use GPU-only properties (opacity, translate Y
  +/-6, scale 0.98<->1) via a single `PlayQuickTransition`; section switches and open/close resize the HWND exactly
  once through `onLayoutChanged()`; no `Height` animation, no `LayoutUpdated` clip handler, no
  `EnableDependentAnimation` anywhere. A 450 ms message-pump guard still finishes a transition if Storyboard
  `Completed` is dropped while rendering is paused. `IsMorphingCard` remains `false`.

### 6. Stale/unkeyed completions could settle a newer run; lost-run detection waited 8-32 s

- Root causes: `HudModel.IsMine(null)` was always true, so an old/unkeyed `Final` could settle the current run.
  `RequestAsync` and the `ContinueLast` steer continuation had no generation check, so a late HTTP answer from a
  stopped/superseded start could bind its run id to a newer state. The supersede rule (`>15 s stuck`) applied to
  typed input only. The watchdog ran only on the 4 s health timer and waited `LostPolls*4 s` / `DownPolls*4 s`.
- Fix:
  - `HudModel.cs:32,188,220,236`: monotonic `runGeneration`; incremented in `Begin` and `Stop`; `RequestAsync`
    receives the generation captured at submit and ignores/retires a stale answer (adds its id to `endedRuns` when
    it did start); the ContinueLast steer continuation is guarded the same way.
  - `HudModel.cs:107-110`: the >15 s supersede rule now applies to any new instruction, typed or spoken.
  - `HudModel.Events.cs:87-90`: once the run id is bound, unkeyed events are rejected; bound ids must match the
    current run; unkeyed events are accepted only while no run id is known (pre-`Started` SSE race).
  - `HudModel.Watch.cs` + new `HudRunWatch.cs`: a 1 s run-watch timer probes `GET /health` immediately once no SSE
    event has arrived for 4 s (`lastEventAt`); an active run is never killed for being slow. Policy extraction fixes
    and tests the probe decision: active run stays; run absent from `agent.active_run` ends after 2 consecutive
    probes; silent service ends after 8; a legacy service that omits the `agent` field is treated as active so old
    builds are not falsely ended. `NoteRunEvent()` resets counters on real SSE progress; `WatchTickAsync` no longer
    resets `lostPolls` after `WatchRun`.

### 7. Result card did not dodge on the approach event before a click

- Root cause: `HudWindow.Wire.cs` returned early for `LastStepApproach` before calling `outputFloat.Dodge(at)`;
  the card only moved after the real step event, while the native click follows the approach after the cursor glide
  and the helper waits/refuses if a codeSkydive window covers the target.
- Fix (`HudWindow.Wire.cs:11-18`): approach events still move the companion cursor only, but now also run
  `outputFloat.Dodge(at)` (after the quiet/game-focus guard) before the click; board rows and follow still run only
  on real steps.

## Mapping to the DSH P2/P3/P4/P8 suggestions

| Item | Taken here |
|---|---|
| P2 coalesced, run-keyed UI updates | Yes: HUD latest-wins refresh, gated summaries/tasks/mic, RunBadge transitions only, OutputFloat resize coalescing, OutputCard icon/text/scroll dirty checks, measure cache. Full immutable snapshot refactor not done. |
| P3 fast authoritative terminal state | Mostly: run generation + exact/unkeyed `IsMine`, stale-start retirement, voice supersede, gap-triggered `/health` probe (4 s gap, 1 s interval, 2 lost / 8 silent probes). No unconditional 10-15 s no-progress kill of a service-confirmed active run (would abort slow planner calls; logs show 9.5 s turn gaps and a 60 s provider call). |
| P4 yield visual overlays | Partly: Dodge now runs on approach before the native click; UI-thread churn that delayed reactions is removed. Click-through/HTTRANSPARENT windows for non-control HUD chrome were not added. |
| P8 keep voice fast path hot | HUD side done: push-to-talk no longer waits on rewrite/intent; local feedback + direct-action fast paths; continuous check retained. Service/helper prewarm is outside this ownership. |

## Files changed (all in `app-win/src/codeSkydive.Win/CommandBar/`)

- Modified: `HudModel.cs` (296), `HudModel.Events.cs` (146), `HudModel.Voice.cs` (239), `HudModel.Speech.cs` (70),
  `HudModel.Watch.cs` (72), `HudView.cs` (249), `HudView.Refresh.cs` (197), `HudView.Voice.cs` (164),
  `HudView.Speaker.cs` (46), `HudWindow.cs` (293), `HudWindow.Wire.cs` (45), `HudMorphCurve.cs` (22),
  `OutputCard.cs` (268), `OutputExpiry.cs` (122), `OutputFloat.cs` (299), `RunBadge.cs` (165).
- New: `HudTranscript.cs` (40), `HudRunWatch.cs` (29), `HudWindow.Measure.cs` (29), `HudSelfTest.cs` (88, compiled
  only with `CODESKYDIVE_HUD_SELF_TEST`), `OutputGlyphs.cs` (61), `OutputIdle.cs` (14), `VoiceCommands.cs` (52).
- Not changed: `MenuRows.cs`, `TaskBoard.cs`, `VoiceInput.cs`, `App.xaml*` (main app), `app-win/CommandBar/App.xaml*`
  (separate WinUI gallery/flight harness project, not part of the shipping app).

## Validation

- Deterministic non-UI tests: `HudSelfTest.cs` (linked with `HudTranscript.cs`, `HudRunWatch.cs`, `VoiceCommands.cs`,
  `OutputIdle.cs` in a temp `net10.0` console project) -> **117 passed, 0 failed**. Covers: planning-row dedupe,
  final/streamed dedupe, blank rows, 80-row cap, folded comparisons, 39-phrase voice-command corpus matching
  `node` results from `src/agent/voicecmd.js`, run-watch policy (active stays; missing after 2 probes; reappearance
  resets; silent service finishes on the 8th; legacy service never ends), card clamp and open-idle bounds.
  Temp harness: `%TEMP%\hud-ux-tests\HudUxTests.csproj` (not copied into the repo or live build).
- Isolated C# builds (repo copied to `%TEMP%\hud-ux-src`; nothing written to `app-win/build` or the live checkout's
  `bin`/`obj`):
  - `dotnet build app-win/CommandBar/codeSkydive.BarHarness.csproj -c Release -p:Platform=x64` -> **0 errors,
    12 warnings** (pre-existing nullable/CsWinRT/CA1416 warnings).
  - `dotnet build app-win/src/codeSkydive.Win/codeSkydive.Win.csproj -c Release -p:Platform=x64` -> **0 errors,
    43 warnings** (pre-existing; includes the existing CS8604 at `HudModel.Events.cs:78` `Finish(fin.Result)`).
- JS unit contract tests reading these sources (no live actions): `node --test test/app-strings.test.js
  test/win-browser-offer.test.js test/vocabulary-builtin.test.js` -> **11 passed, 0 failed** (includes the
  `bool Held => ... model.OffersBrowser is not null` check in `test/win-browser-offer.test.js:20-21`).
- No live HUD/desktop interaction or screenshot capture was performed, per assignment.

## Remaining risks / follow-ups

- Click-through for non-interactive HUD chrome (RunBadge body, bar glass, output card body when not hovered) is not
  implemented; a target under those surfaces can still be covered even though the result card now dodges earlier.
- The run watchdog intentionally does not terminate a run that `/health` still reports as active, even after a long
  silence; a wedged planner whose active_run stays set can still hold `规划中` until stopped or the service reports
  the run gone. A hard no-progress budget needs a service-side idle/cancel signal to avoid killing slow models.
- Hovering the compact card still pauses its expiry (unchanged intentional behavior); an expanded transcript now
  always collapses after `max(10 s, MessageSeconds)` idle even while hovered/focused.
- `VoiceCommands.cs` mirrors `src/agent/voicecmd.js`; if the JS patterns change, the C# list and the fixed-corpus
  test must be updated with it.
- Quiet/game-focus transitions do not raise `StateChanged`; an already visible result card/badge still waits for the
  next model notification to vanish (pre-existing, outside this change).
- Runtime visuals (XAML layout, actual frame timing, click-through geometry) still need a manual/automated HUD smoke
  test on the Windows desktop; only compilation and pure logic tests were possible here without touching the desktop.
