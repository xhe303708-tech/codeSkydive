# Windows click and observation path: audit, fixes and validation (2026-12-26)

Scope: the Windows native helper input/observation path (`native-win/src/**`), the JS executor
(`src/executor/**`), `src/engine.js`, `src/platform/win32*.js` and `src/action-scheduler.js`.
C# HUD, `src/agent/**`, `src/voice/**` and existing non-click tests were owned by other lanes;
cross-owner items are listed at the end. No live desktop clicks, no UAC and no audio were used.

## 1. Evidence read (read-only)

- `%LOCALAPPDATA%\codeSkydive\traces\2026-12-26\*.jsonl`: 77 completed `click` tool events.
  Two clicks on 2026-12-25 23:46Z (07:46 local) took **5219 ms / 5244 ms** on an older helper.
  Later clicks took **66-428 ms** (`steps_ms`), with the helper step dominating and `state_ms`
  at 5-82 ms; 49 of 77 clicks had `steps_ms <= 250 ms`, the slow tail matched the PrintWindow
  verification loop below.
- Seven clicks and one key press failed at 17:26-17:32 local with
  `permission: elevated (msedge.exe)`. `%LOCALAPPDATA%\codeSkydive\native.log` shows the helper
  listening at `integrity medium` during that window and at `integrity high` from 18:49 local;
  later clicks succeeded. Edge on this host runs at High integrity, so this is UIPI, not a
  coordinate bug: it needs the user-approved elevated pipe (`AdminChannel`), never silent UAC.
- `native.log`: 4044 `click: cursor changed`, 38 `click: foreground, focus, cursor changed`,
  87 UIA `0x80004005` lines (older burst), and `idle: physical-only low-level input hooks active`
  in every current helper process.
- Edge has no `%LOCALAPPDATA%\Microsoft\Edge\User Data\DevToolsActivePort` file and its running
  processes have no `--remote-debugging-port`, i.e. CDP is unavailable on this host. Before this
  fix every click/type/key on an unknown app therefore ran the PowerShell/WMI port probe before
  the native call.
- `docs/research/dsh-cua-rc5-analysis.md` P1/P4-P7 (DSH 0.3.0-rc.5) was used as the design
  reference: never put animation on the input path, release the desktop lock before waiting,
  bind targets to immutable observations, treat dispatched as evidence not proof.

## 2. Root causes and fixes

### 2.1 CDP port discovery on the click hot path (latency)

`src/executor/cdp.js` `resolvePort()` awaited `probePort()` (`queryWin32Port`, a
`powershell.exe Get-CimInstance Win32_Process` spawn with a 3 s timeout) whenever the negative
cache (10 s) expired. It ran for every app, not only browsers, so each isolated voice click paid
hundreds of ms before the native helper even saw the click.

Fix (`src/executor/cdp.js:25-27,144-171`): the WMI probe is restricted to Chromium browsers
(`PROBE_IMAGES`), started at most once per negative window **in the background and never
awaited**; the answer is cached for the next action, negative TTL is 120 s, and env ports plus the
cheap `DevToolsActivePort` file check stay on the fast path.

### 2.2 CDP could click the wrong tab or the wrong scale

`CdpBridge.session()` picked the first `page` target of `/json/list` even if it was a hidden
background tab, and `tryOp()` sent `Input.dispatchMouseEvent` with no visibility proof. A hidden
tab accepts CDP input without changing what the user sees, while `NativeExecutor.click()` treated
it as success. Also `NativeExecutor` passed a source-space agent target through the frame
`scale` (derived from rendered `contentWidth/sourceWidth`), which is off by the downscale factor
whenever the frame was resized (`maxWidth`).

Fix:
- `cdp.js:174-212,284`: iterate page targets (max 6), connect and skip any whose
  `document.visibilityState === "hidden"`; cache only a visible page, and re-check visibility
  right before every op. No visible page -> `tryOp` returns `null`, so the native helper handles
  the action. All-hidden/empty cases fall back cleanly.
- `src/executor/native/click-ops.js:34,66`: `cdpScale()` derives the per-call ratio from the same
  token binding as the native click: `ratio = token.scale * boundSize.width / contentWidth`
  (source-space target -> `dpi`, image-space target -> frame scale). `clickCall()` passes that
  ratio to CDP and skips CDP entirely for an explicit `route: "physical"`.
- `src/executor/native/token-cache.js`: tokens now carry `scale`, and helper-reported
  `crop_width`/`crop_height` (clamped crop) override the unclamped request crop.

### 2.3 Stale marks could resolve to a different element

The helper `click` path ignored `capture_id`: `resolve_mark()` read only
`shared::last_marks(hwnd)` (latest mark list) and UIA marks were re-centred with
`ElementFromPoint` at the cached point without checking the element identity. A model mark from an
older screenshot could therefore click whatever element now had the same numeric id in a newer
frame. `NativeExecutor` also sent `capture_id` only when `opts.captureId` was explicit (not for
plan mark clicks that only carried a frame token).

Fix (`native-win/src/win/shared.rs`, `frame.rs:63,144,185`, `marks.rs:24-165`,
`router_input.rs:146-165`, `src/executor/native/click-ops.js:66-104`):
- `shared::marks` stores a `MarkSet { capture_id, frame_origin, marks }` with each mark's box,
  label, control type and source; `frame_op` creates one capture id, caches marks under it and
  adds `crop_width`/`crop_height` to the reply.
- `plan_mark()` rejects a supplied `capture_id` that differs from the mark set with
  `stale-mark: ... observe again for fresh marks`, rejects unknown ids, and translates OCR marks
  by the window's move since capture. A mark whose translated centre is outside the current
  window is rejected as stale.
- `Router::resolve_mark()` re-grounds UIA marks by `ElementFromPoint`: the live name
  (whitespace-cleaned like the cached label) and control type must match and the live box must
  still be close to (or contain) the captured box; otherwise `stale-mark: ... now a different
  element or has moved`. It never clicks a different control at the old point.
- `NativeExecutor.click()` derives `capture_id` from the explicit `captureId` or the frame token
  (`tok.id`) and sends it with mark clicks; helper errors are surfaced without a blind retry.

### 2.4 Verification held the locks and used a slow capture

`router_input.rs` ran user-busy waits (up to 900 ms) and post-click luma sampling
(`verify_after`, three sleeps 35/50/60 ms plus up to four synchronous `PrintWindow` calls) inside
the per-process gesture lock and desktop `GATE`. A slow app could hold other input for most of a
second; a late repaint was reported as "unchanged" and could invite blind repeats.

Fix:
- `native-win/src/input/verify.rs:54-110`: `LateVerify` carries the pre-click signature and
  writes `changed_ratio`/`verified`/`effect`/`note` **after** the gesture lock and gate are
  released. Sampling stops at the first visible change. Screen sampler waits `[18, 40, 55]` ms;
  background (PrintWindow) sampler waits `[20, 40]` ms. If no pre-click capture existed the
  effect stays `unknown` (never a false `unchanged`).
- `native-win/src/win/capture.rs:190`: `screen_luma_sig()` uses a GDI screen `BitBlt` of the
  window frame (~few ms; layered HUD/agent cursor windows are not captured), so foreground
  physical clicks no longer pay PrintWindow. Background clicks keep PrintWindow because the
  target may be covered. UIA Invoke/SelectionItem success stays `effect: "unknown",
  verified: false` (`uia_reply` in `router_input.rs`).
- `native-win/src/win/router_input.rs:52-76`: user-busy admission runs before the gesture lock
  and gate for foreground routes and for Chromium background routes (`brief_focus`), using
  `input::needs_brief_focus()`; `input_held()`/`run_input()` return the pending `LateVerify`,
  and `input()` runs `finish()` after `gestures.with` and the gate have dropped.

### 2.5 Foreground session leaked and physical gestures could interleave

`foreground::ensure_for_click()` created a persistent session with no way to tell an
auto-started click session from an explicit `focus_session begin`, and `router.reset()` never
ended it. `RunToolbox.focusApp()` does nothing unless legacy focus is enabled, so an auto-route
click left the target window in front indefinitely (deactivating the HUD). Physical routes also
held only the shared `GATE`, so two concurrent physical clicks on different apps could bring one
window forward, then send the other's button events at the wrong target.

Fix:
- `native-win/src/input/foreground.rs:27-29,150-181`: sessions record `explicit`; automatic
  sessions start `explicit=false`, an explicit `focus_session begin` upgrades/sets it true.
  `end_auto(pid)` ends only auto sessions (matching app pid when given) and restores the previous
  foreground.
- `native-win/src/win/router.rs:132-146,178,190,214`: `reset(app)`/`reset()` call `end_auto(...)`
  after each request/turn; `focus_session`, `raise` and `open(front:true)` take `GATE.exclusive()`.
- `native-win/src/win/router_input.rs:52-76`: non-background gestures hold the gate alone around
  focus setup, dispatch and the focus snapshot/restore; background routes keep the shared gate
  and `brief_focus`'s own exclusive upgrade.

### 2.6 Clicks under a cover, focus steal, or wrong cursor landing

Physical clicks never checked what the mouse would actually hit; they sent button events at the
computed point even if another app's window, our HUD, or a focus switch had changed the target
since the frame.

Fix (`native-win/src/input/mouse.rs:109-153,201`, called from `drag.rs`):
`press_ready()` runs after the cursor is positioned and immediately before any button-down and
re-checks (a) `GetCursorPos` equals the intended point, (b) `GetForegroundWindow()` belongs to the
target app (same pid, resolving UWP frames through `geom::owner_pid`), and (c) the root window
under the point belongs to the target app. Our own HUD card gets a short bounded 320 ms wait to
dodge; another app's window fails with `covered: ... nothing was clicked`; a focus steal fails
with `focus-changed: ... nothing was clicked`; a failed cursor landing fails with
`cursor-verify: ...`. `physical_click` also waits 20 ms after a real foreground change so the
pre-click screen sample sees the focused window.

### 2.7 Coordinate binding and WGC frame freshness

- `NativeExecutor.measured()` used `sourceWidth/sourceHeight` for an unbound click, while the
  model's coordinates are pixels of the rendered screenshot (e.g. MCP `observe` with `maxWidth`);
  that scaled clicks wrongly whenever the frame was resized. It now uses the token's rendered
  `width/height` (`src/executor/native.js` `measured`), and click/drag/scroll all share
  `tokenBinding()` (`click-ops.js:24`), which prefers explicit `size`, then the token's image
  pixels, and binds the token's window. `Engine.act` now always forwards `hooks.size`/`token`/
  `tokenId`/`captureId` for drag and scroll (previously drag only did so with modifiers and scroll
  never did), so agent source-space conversions and MCP image-space clicks stay consistent.
- `native-win/src/win/capture_pool.rs:36,92,96,171,269`: the WGC pool treated a cached frame as
  fresh for 200 ms even when new frames had already arrived but were not read back. `Slot` now
  tracks `read_seq`; an unread arrival yields `Plan::ReadPending` and reads the newest frame
  without waiting, so the observation after a click is not the pre-click image.

### 2.8 Animation and HUD enrichment on the click critical path

`Engine.act` awaited `hooks.onApproach` and `preGlideBeforeClick` (170-440 ms glide + settle)
before every click, and awaited `onStep`, whose `resolveStep` may call `x.elementCentre()` (an
extra helper RPC) for element clicks. Fix (`src/engine.js:109-127,145-159,184`): the approach
target is recorded with `approachOnly()` (no sleep); approach/click HUD hints are invoked without
awaiting their promises and their rejections are swallowed; drag/scroll receive frame bindings.
The existing `test/approach-glide.test.js` expectation was updated to assert the click is not
delayed by the glide.

### 2.9 Local-first `locate_click` wiring

`locateLocalFirst()` (`src/local/ground-local.js`) was not called from `Engine.act`.
`locate_click` now calls `locateLocalFirst({x, app, description, signal})` first
(`src/engine.js:184-197`): a returned `{error}` fails the step (LOCAL_ONLY miss / privacy
withheld); a local mark hit clicks `{mark: markId}` bound to the token; a local VLM point clicks
that point in source space; only `null` falls back to the existing `x.frame()` +
`vision.locate()` path. `test/local-grounding-bridge.test.js:126` passes again.

## 3. Files changed

- JS: `src/engine.js`, `src/executor/cdp.js`, `src/executor/native.js`,
  `src/executor/native/click-ops.js` (new), `src/executor/native/token-cache.js`.
- Rust: `native-win/src/input/{mod.rs,verify.rs,foreground.rs,mouse.rs,drag.rs}`,
  `native-win/src/win/{mod.rs,router.rs,router_input.rs,shared.rs,frame.rs,marks.rs (new),capture.rs,capture_pool.rs}`;
  tests moved to `native-win/src/win/{router_input_test.rs,capture_pool_test.rs}` (keeps every
  touched file <= 300 lines; one pre-existing warning remains for `Captured.frame`).
- Tests (new, offline fakes only): `test/click-native-binding.test.js`,
  `test/click-native-cdp.test.js`.
- Updated stale assertions for intentional new behavior: `test/approach-glide.test.js`,
  `test/cdp.test.js`, `test/native-backend.test.js`, `test/mcp-compact.test.js`,
  `test/perf-pipeline.test.js`.
- Verified `src/platform/win32.js`: helper launch and `openApp` use absolute
  `%SystemRoot%\explorer.exe` plus a PATH containing System32/Windows (`withSystemPath`), so the
  earlier `spawn explorer.exe ENOENT` failure is covered; no change needed.

## 4. Validation

- `cargo test --manifest-path native-win/Cargo.toml` with isolated
  `CARGO_TARGET_DIR=%TEMP%\codeskydive-click-native-target`: **76 passed, 0 failed**
  (including new `win::marks`, `input::verify`, `win::capture_pool`, `win::router_input` tests).
- `node --test test/click-native-binding.test.js test/click-native-cdp.test.js`: **13 passed**.
- Focused click/native suites (`native-executor`, `native-backend`, `native-bg-input`,
  `native-tools`, `win-coords`, `coords-chain-main`, `win-native-bridge`, `double-click`,
  `input-guard`, `front-input`, `action-speed`, `action-result`, `cdp`, `win-shots`, `coords`,
  `mcp-compact`, `local-grounding-bridge`, `approach-glide`, `win-sota-agent`, `perf-pipeline`):
  all pass after the stale-assertion updates above.
- Full `node --test test/*.test.js`: **1202 tests, 1193 pass, 2 fail**; both failures are in
  `test/perm-grants.test.js` (`approval_id` undefined) and were already failing before this work
  (unrelated agent runtime test file, not touched here).
- No live clicks, no UAC, no real helper/desktop run was performed; every new test uses fakes or
  loopback mock servers with port 0.

## 5. Residual risks and cross-owner items

- **Elevated targets (UIPI)**: medium helper cannot drive High-integrity Edge/Explorer. The
  7 elevated failures in the trace remain a configuration/UX matter (the user must enable Admin
  control and approve UAC); this change neither bypasses UIPI nor auto-elevates.
- **HUD click-through / dodge on approach** (C# owner): `press_ready` waits up to 320 ms for a
  codeSkydive window over the point and then refuses with `covered:`. The durable fix is
  click-through visual layers and `OutputFloat.Dodge` reacting to the approach event (DSH P4).
- **Focus cleanup for built-in agent** (`src/agent/run-tools.js` / `run-tools` at 309 lines):
  auto sessions now end at `reset(app)` (agent turn end / MCP act end); if the agent wants a
  session held across turns it should call explicit `focusSession begin` and `endFocus` in a
  `finally`. No helper change is needed.
- **`locate_click` local-first** adds one annotated `observeFrame` when the cached token has no
  SoM marks; on miss the vision fallback then captures a plain frame. This is the intended
  local-first order but trades a capture for local-only/privacy safety.
- **UIA mark identity**: same-named identical siblings that replace each other at the same box
  without a new observation cannot be told apart by name/type/box; `capture_id` staleness covers
  the normal re-observe path. Storing UIA RuntimeId would close this fully at extra COM cost.
- **CDP**: chrome offsets still rely on `window.outerWidth/innerWidth` arithmetic; background
  WMI probe enriches only the next action (the first action after enabling remote debugging uses
  the native helper). Env port maps remain the deterministic path.
- **Verification is bounded feedback, not proof**: repaints after the ~113-120 ms sampling window
  report `unchanged`/`unknown`; the next observation (now WGC-freshness fixed) is authoritative.
  UIA Invoke remains unverified by design.
- **Cancellation/timeout ghost actions (DSH P7)** and helper protocol ids were not implemented in
  this pass; a timed-out request can still complete in the helper after the host rejects it.
- Pre-existing unrelated unit failures: `test/perm-grants.test.js` (2 tests).
