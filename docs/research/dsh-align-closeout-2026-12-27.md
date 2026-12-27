# DSH CUA-aligned architecture upgrade — closeout (2026-12-27 01:10 CST)

This pass implemented the four remaining architecture gaps identified after the DSH CUA 0.3.0-rc.5
research. All four lanes worked in parallel, merged without reverting prior changes, and are deployed.

Detailed lane reports:

- `docs/research/dsh-align-protocol-cancel-2026-12-27.md`
- `docs/research/dsh-align-input-modes-2026-12-27.md`
- `docs/research/dsh-align-cua-objects-2026-12-27.md`
- `docs/research/dsh-align-animator-process-2026-12-27.md`

## 1. Explicit app/window objects and operation-ID isolation

- New `Cua` API in `src/cua/` (`objects.js`, `window.js`, `snapshot.js`, `inputs.js`, `errors.js`) exposed
  as `Runtime.cua(owner)`: `cua.app(name)` -> `CuaApp`; `app.window(hwnd)` / `app.mainWindow()` ->
  `CuaWindow`; `window.observe()` -> snapshot-scoped elements/marks; `click/type/key/drag/scroll` require
  a live snapshot and always send explicit `window`, `pid`, `capture_id` and snapshot metadata to the
  helper. Cross-window and stale snapshots fail with `stale-snapshot` before dispatch.
- Every Cua operation carries a monotonic owner-scoped `opId`; transport requests use per-owner ids.
  `frame-ops.js` / `element-ops.js` forward optional `window`/`pid`; helper `resolve::bind_window` already
  selects that exact HWND.
- Tests: `test/cua-objects*.test.js` (13 tests), including assertions over actual NativeExecutor JSON-line
  requests for frame/ax/click/type/key/drag/scroll.

## 2. Separate `backgroundInput` / `systemInput` modes with an approval boundary

- New input policy (`src/executor/input-policy.js`, `<stateDir>/input-policy.json`, env
  `CODESKYDIVE_INPUT_MODE` / `CODESKYDIVE_SYSTEM_INPUT`):
  - `mode`: `"auto"` (default: background first, approved system fallback), `"background"` (never
    physical/foreground; `needs-focus` -> `system-input-required`), `"system"` (explicit physical route,
    skipped CDP, authorized before dispatch).
  - `systemInput`: `"ask"` (default, per-run approval via the permission broker), `"allow"`, `"deny"`.
  - HTTP `GET/POST /agent/input-policy` exposes/updates the policy. Live service currently returns
    `{mode:"auto", systemInput:"ask"}`.
- `RunToolbox` supplies a run-scoped authorizer through `input-context.js`; the request is
  `kind:"system_input"` so the existing three-tier permission broker / HUD approval card decides.
  `ask-risky`/`always-ask` prompt, `allow-all` auto-allows, session grants reuse; direct callers without
  an authorizer only pass when the policy or legacy env explicitly allows.
- Signals are plumbed from Engine/RunToolbox through executor methods into `NativeClient.call`.
- Tests: `test/input-modes-*.test.js` (policy, executor, signal, agent approval) plus updated baseline
  tests that intentionally exercised physical fallback.

## 3. Native cancel / quarantine protocol

- Helper: per-connection cancellation registry (`native-win/src/win/cancel.rs`), pipe reader intercepts
  `{"op":"cancel","target":<id>}` before the worker pool and answers
  `{ok:true, cancelled, finished, found, target}` immediately; workers skip queued cancelled jobs, set a
  thread-local cancel guard and checkpoint between clicks/type chunks/drag steps, sleep/poll loops, wait
  loops, launch waits and before dispatch.
- `NativeClient`: independent channel per owner (`runWithConnection` AsyncLocalStorage), own socket,
  pending map, ids and quarantine state. Caller abort/timeout sends a cancel control request and waits
  `cancelGraceMs` for the ack; original rejects with `ECANCELED`/`ETIMEDOUT`; missing/invalid ack or
  socket failure quarantines that owner channel, rejects its pending calls and reconnects cleanly on the
  next call. Input ops are never auto-retried.
- Per-Agent integration: MCP `ToolDispatcher.call` uses `runWithConnection(owner ?? client)`; built-in
  agent runs use stable owner `agent:built-in`; `reset()` sees any connected owner channel.
- Tests: `test/native-cancel.test.js`, `test/native-cancel-wiring.test.js`, Rust `win::cancel` /
  `lanes` tests. Residual: in-flight COM/UIA/OCR/shell calls are only cooperatively cancellable; a
  gesture already sent cannot be rolled back.

## 4. Out-of-process animation and per-Agent connections

- `codeskydive-native.exe --animator` is a separate native process mode (no extra executable/package):
  reads JSON-lines follow/dismiss/clear/config/shutdown from stdin, renders per-agent click-through
  layered cursor windows + glide/ripple/fade/pill on its own Win32 message loop; `--dry-run` protocol
  smoke was verified with exit 0 and no window creation.
- C# `CursorAnimatorClient` launches the helper with `--animator`, writes serialized JSON commands;
  `CursorCompanion` forwards Follow/Dismiss/Clear/Preview when active and keeps the existing in-process
  `AgentCursorWindow` path as fallback if the helper is missing/fails/exits. Quiet/game-focus clears
  the animator immediately.
- Per-Agent transport isolation is the same per-owner channel architecture above: each MCP session,
  built-in agent and Cua owner gets its own helper connection while the helper's shared gates/gesture
  lanes keep one desktop coherent.
- Rust animator tests (22) + C# temp harness + app build verified. Live overlay drawing was not shown
  because the user's foreground is a game; animator starts lazily on the first cursor Follow.

## Final verification (2026-12-27 01:09–01:11 CST)

| Gate | Result |
|---|---|
| Node full suite `node test/run.js` (live service running) | **1263 tests, 1256 passed, 0 failed, 7 skipped**, exit 0, 7.9 s |
| New/targeted tests during lanes | cua-objects 13/13; input-modes policy/executor/signal/agent all pass; native cancel 22/22 incl. client/fresh/dispatcher; protocol lane full 1263 total green |
| Rust helper `cargo test` | **103 passed, 0 failed** (includes animator + cancel + existing tests) |
| Rust release helper | built successfully; 1,422,336 bytes; SHA-256 `39d46e7088298ff5886799513d81292f754a5e26c31ffd6f443f95276e8a6c68` |
| WinUI Release build | **0 errors, 0 warnings** on final incremental build |
| HUD pure-logic self-test | **117 passed, 0 failed** |
| Animator protocol dry-run | exit 0, invalid JSON logged/skipped, shutdown clean |
| Changed/new source files >300 lines | none |

## Deployment

- Backups: `%LOCALAPPDATA%\codeSkydive\backups\pre-dsh-align-20261227-010927\` (plus earlier
  `pre-continue-...` and `pre-merge-...` backups).
- New app DLL (`e2ba9106324f10124a528c41d568a541c3ef9eaa83fa7b02d1e298238e656aca`) deployed to both
  `%LOCALAPPDATA%\Programs\codeSkydive\` and `app-win\build\`.
- New helper (`39d46e70...`) deployed to installed app, LocalAppData native/bin, repo release target and
  `app-win\build\`; installed service fallback synced with the new JS modules.
- Restarted background app PID 49876; Node service PID 42148 on `127.0.0.1:18790`; ASR preloaded at
  01:10:04; `/health` healthy; `/agent/input-policy` returns `{mode:"auto", systemInput:"ask"}`; no
  visible codeSkydive HUD windows remain. Live helper/animator are started lazily on first use.

## How to use the new switches

- Input mode: `POST http://127.0.0.1:18790/agent/input-policy` with e.g. `{"mode":"background"}` or
  `{"mode":"auto","systemInput":"ask"}` (GET returns current effective policy).
- Per-run approval: with `execution-permission` at `ask-risky` or `always-ask`, the first action needing
  physical mouse/keyboard/foreground shows the existing HUD approval card; choose allow once/session.
- Cancellation: callers pass an `AbortSignal` to executor/Engine operations (agent stop/steer and MCP
  request aborts already propagate signals).
- Explicit handles: `runtime.cua(owner)` -> `await cua.app("Notepad")` -> `const w = await app.mainWindow()`
  -> `const snap = await w.observe({screenshot:true})` -> `await w.click(snap.element("Save"))`.
