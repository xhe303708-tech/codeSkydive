# DSH-CUA alignment: separate cursor animator process (2026-12-27)

## Goal

Move agent-cursor animation and layered-window ownership out of the WinUI app process into a
standalone animator mode of the existing helper binary, mirroring DSH CUA's separate animator
process. `codeskydive-native.exe --animator` reads JSON-lines commands from stdin, renders
click-through layered windows on its own Win32 UI thread, and exits cleanly on `shutdown` or EOF.
The in-process `AgentCursorWindow` path remains as a fallback so cursor feedback never disappears
when the helper is missing or a launch/write fails.

## Delivered files

Rust (helper):

- `native-win/src/main.rs` — detects `--animator` anywhere in argv before `win::run()` (so the
  animator never enters the pipe server or single-instance guard) and calls `animator::run(&args)`.
- `native-win/src/animator.rs` — module root, `run(args) -> i32`, `--dry-run` stream loop, tests.
- `native-win/src/animator/protocol.rs` — tolerant JSON-lines parser and newline reader.
- `native-win/src/animator/motion.rs` — speed profiles/easing and agent tint palettes.
- `native-win/src/animator/state.rs` + `state_tests.rs` — platform-neutral animation engine.
- `native-win/src/animator/raster.rs` + `raster/geometry.rs` — premultiplied-BGRA software raster.
- `native-win/src/animator/font.rs` — compact 5x7 pixel font for agent/caption badges.
- `native-win/src/animator/render.rs` — composes aura, ripple, arrow, rim, logo tail, badges.
- `native-win/src/animator/win.rs` — layered popup window + reusable DIB and ULW upload.
- `native-win/src/animator/runtime.rs` — stdin reader thread, mpsc channel, timer message loop.
- `native-win/Cargo.toml` — only added the `Win32_System_LibraryLoader` feature (for
  `GetModuleHandleW`); `Win32_Graphics_Gdi`, `Win32_UI_WindowsAndMessaging`, `Win32_UI_HiDpi` and
  `Win32_System_Threading` were already enabled. No new crates; `Cargo.lock` unchanged.

C# (app):

- `app-win/src/codeSkydive.Win/Companion/CursorAnimatorClient.cs` — child-process lifecycle and
  serialized JSON-lines writer.
- `app-win/src/codeSkydive.Win/Companion/CursorCompanion.cs` — lazy animator start, forwarding,
  quiet/game clearing, and fallback to the existing `AgentCursorWindow`.

## Protocol (`--animator`, stdin/stdout)

UTF-8, one JSON object per line. Unknown fields are ignored. Blank lines are no-ops. Invalid
JSON, non-object lines, unknown `cmd` values and missing/invalid required fields are logged to
stderr and skipped (the process never panics or exits on a bad line). Invalid UTF-8 is read
lossily and then fails JSON parsing as a skipped line.

| `cmd` | Fields | Behaviour |
|---|---|---|
| `follow` | `id` (required non-empty string), `x`, `y` (required finite numbers, screen pixels), `agent` (string, default `""`), `caption` (string or null), `approach` (bool, default false), `speed` (`balanced`\|`fast`\|`deliberate`; unknown falls back to config), `dark` (bool; omitted falls back to config), extra fields ignored | Creates a cursor at `(x, y)` or glides the existing cursor with the same `id` from its current position to `(x, y)`. Resets the idle deadline to 3.5 s. A non-approach follow ripples immediately when at/near target (≤10 px) and otherwise on arrival; `approach` never ripples. |
| `dismiss` | `id` (required), `afterSeconds` (finite number, default 2.0, clamped 0..86400) | Sets that cursor's fade-out/removal deadline. Unknown ids are ignored. |
| `clear` | none | Destroys all animator windows and cursor state immediately (used for quiet mode/game focus). |
| `config` | `speed`, `dark` (both optional) | Updates defaults for later follows that omit `speed`/`dark`. |
| `shutdown` | none | Destroys all windows, stops the timer, exits with code 0. |

`--dry-run` parses and applies the same stream to the platform-neutral `Engine` with a synthetic
clock (no Win32 calls, no windows), logs bad lines to stderr, and returns 0 on `shutdown` or EOF.
Live mode returns 0 on `shutdown`, stdin EOF/disconnect, or `WM_QUIT`; 1 on UI-thread setup or
message-loop errors. Empty/whitespace arguments other than `--dry-run` are ignored.

Output: stdout is unused; stderr carries diagnostics only (inherited/redirected, drained by the
C# client so the child can never block writing).

## Live runtime and rendering

- Main thread: `SetProcessDpiAwarenessContext(PER_MONITOR_AWARE_V2)`, registers the window class,
  arms a 16 ms `SetTimer(None, 0, 16, None)`, pumps `GetMessageW`, drains queued stdin commands,
  advances the engine and syncs windows every tick. There is no input injection, screenshot,
  UAC, or activation path anywhere in animator mode.
- Stdin thread: blocking reader that forwards `Line`/`Eof`/`ReadError` through
  `std::sync::mpsc`; all Win32 calls stay on the UI thread.
- Windows: one `WS_POPUP` per cursor id with
  `WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE`,
  top-down 32-bpp DIB (306×168, tip at 57,57), shown with `ShowWindow(SW_SHOWNOACTIVATE)` after
  the first `UpdateLayeredWindow(ULW_ALPHA)` upload. Frames are premultiplied BGRA. A per-window
  `FrameKey` (origin, quantised alpha, ripple radius/alpha, content hash) skips redundant raster
  and upload work while idle. `Drop` destroys the window and releases DIB/DC/handle resources.
- Motion: `Speed` profiles mirror `AgentCursorMotion.cs` / `src/action-speed.js`:
  balanced 130 + 0.16·px clamped 170–300 ms, fast 80 + 0.09·px clamped 105–190 ms,
  deliberate 200 + 0.28·px clamped 240–380 ms; cubic ease-out; distance measured between current
  and target tip positions. Cursor materialises at target for a new id.
- Timing: fade-in 80 ms; fade-out over the last 220 ms before the deadline; default idle
  deadline 3.5 s after each follow (`Dismiss` overrides it, e.g. Preview's 30 s); removal at
  deadline. Ripple lasts 430 ms, expanding 6→50 px with decaying opacity and a trailing inner ring.
- Tints mirror `CursorTint.cs`: skydive brand gradient, Claude coral, DeepSeek blue, GPT/Codex/
  OpenAI purple, WorkBuddy green, Grok rainbow gradient; other agents use the same 64-bit
  wrapping `h = h*31 + scalar` hash into the six teal/pink/amber/sky/bronze/slate fallbacks.
  Per-agent collision reassignment (`CursorTint.Assign`) is not implemented; each agent gets
  its preferred family colour.
- Glyphs: blocky 5x7 bitmap text (uppercase; non-ASCII punctuation renders as spaces) in an
  agent pill (max 16 chars) and optional dark caption pill (max 20 chars, `...` truncation).

## C# client (`CursorAnimatorClient`)

- Locates `codeskydive-native.exe` in `AppContext.BaseDirectory` (used by repo build and
  installed layouts); `TryStart()` returns false without spawning if absent.
- `ProcessStartInfo`: `UseShellExecute=false`, `CreateNoWindow=true`, `RedirectStandardInput=true`,
  `RedirectStandardError=true` (async handler drains and discards stderr; stdout not redirected
  and unused). It never activates a window.
- `Active` is true while the child is alive and not disposed. `Process.Exited` and any write
  failure flip it false so the companion can fall back to `AgentCursorWindow`. `TryStart()`
  relaunches if called again after exit/failure.
- `Follow(id, agent, x, y, caption, approach, speed, dark)` serialises with `Utf8JsonWriter`
  under one lock and writes one newline-terminated line (`\n`, UTF-8, `AutoFlush`). Non-finite
  coordinates are rejected. Speed is normalised to deliberate/fast else balanced.
  `Dismiss(id, afterSeconds)` writes the override (clamped 0..86400); `Clear()` writes `clear`.
- `Dispose()` is idempotent: sends `shutdown`, closes stdin, waits 350 ms, then `Kill()`s only
  its own child if still alive (100 ms more wait) and disposes the `Process`. It never kills by
  name or touches other helper instances.

## `CursorCompanion` integration

- Full public API is unchanged: `CursorCompanion(DispatcherQueue)`, `Follow`, `Dismiss`,
  `Preview`, `AccentColor`, `Dispose`.
- `Follow`: quiet/game-focus guard first (calls `DismissAllNow()`). Without a target point it
  degrades to `Dismiss(id, idleTimeoutSec)` as before. Otherwise `EnsureAnimator()` lazily starts
  the client (retry cooldown 5 s after a failed launch/exit). When active, the companion sends
  `follow` with the current `AppPrefs.ActionSpeed` and `DesignTheme.IsDark`, then `dismiss` with
  the caller's idle timeout (3.5 s default; Preview 30 s), and drops any in-process windows so
  nothing is double-drawn. If the animator is unavailable or the follow write fails, the call
  falls back to the existing in-process `AgentCursorWindow` path.
- `Dismiss`: forwards to the active animator and also dismisses an in-process cursor for that id
  if one exists.
- `Preview`: unchanged six-agent layout from `HudPlacement.ComputePosition(600, 136)`; each calls
  `Follow(..., idleTimeoutSec: 30.0)` so it is forwarded to the animator when active.
- Quiet/game state: `QuietStateChanged` handler and the `Follow` guard call `DismissAllNow()`,
  which sends `clear` to the animator immediately and disposes in-process windows.
- `Dispose`: unsubscribes, disposes the animator client (`shutdown` + bounded wait + own-child
  kill) and disposes any in-process windows.

## Validation evidence

- `CARGO_NET_OFFLINE=true CARGO_TARGET_DIR=%TEMP%\codeskydive-animator-target cargo test
  --manifest-path native-win/Cargo.toml`: **103 passed, 0 failed** (22 animator tests: protocol
  parsing/tolerance/lossy UTF-8, glide profiles/easing/tints, engine timing/ripple/fade/clear/
  config/shutdown, render coverage/corners/ripple/zero-alpha, dry-run stream exit semantics).
- `cargo build --release --manifest-path native-win/Cargo.toml` into the temp target: success,
  offline. No repo/live helper binaries or `app-win/build` artifacts were overwritten.
- Release helper `--animator --dry-run` smoke (PowerShell `Process` with redirected stdin/out/err):
  valid follow (new + move), approach follow, config, dismiss, clear, shutdown → **exit 0**,
  stdout empty; injected `not-json` and unknown `cmd` → logged to stderr, skipped, still exit 0.
- Live mode lifecycle smoke **without any `follow` command** (so no layered window is ever
  created and nothing appears on the desktop): open stdin stays alive (timer loop), a bad line is
  logged to stderr without exiting, `shutdown` → exit 0; immediate EOF → exit 0; `shutdown` with
  extra `--dry-run`/unknown args parsing → exit 0. (No live desktop overlay test was performed
  here: the interactive desktop is in use by a game, which is explicitly out of bounds.)
- C# temp harness (outside the repo): compiled `CursorAnimatorClient.cs` against a fake
  `codeskydive-native.exe` that only logs stdin lines. Confirmed lazy `TryStart`, `Active`,
  JSON shapes for follow (caption/quotes/`<>&` escaping, approach, null caption), dismiss,
  clear, `Dispose` idempotence and exit; harness exit 0. Feeding those captured lines into the
  Rust release helper's `--animator --dry-run` → exit 0 with empty stderr, confirming wire
  compatibility.
- `dotnet build app-win/src/codeSkydive.Win/codeSkydive.Win.csproj -c Release -p:Platform=x64
  --no-restore`: **0 errors**. Warnings reported by the full build are pre-existing analyzer
  warnings in other files (CsWinRT1032 collection expressions, CA1416 capture APIs, etc.); no
  warnings originate from `CursorCompanion.cs` or `CursorAnimatorClient.cs`.
- Renderer preview PNG generated only in `%TEMP%` via the test's opt-in
  `CODESKYDIVE_ANIMATOR_PREVIEW` env var and inspected; agent pill and caption pill show full
  text ("CLAUDE CODE", "REVIEWING THE DIFF") with transparent window corners.

## Residual risks and limits

- **Live visual animation was not exercised on the interactive desktop** under the task's
  no-overlay constraint. The live path was validated by code review, compilation, unit tests,
  dry-run smoke, and a no-cursor live lifecycle smoke; a hands-on pass when the desktop is free
  should confirm ULW placement, DPI behaviour and timings against the in-process cursor.
- Rendering is fixed at 96-DIP pixel metrics inside a per-monitor-DPI-aware process: coordinates
  and window placement are physical pixels, but the arrow/badges do not scale up on high-DPI
  monitors like the in-process Win2D renderer. Visual parity is approximate (software AA arrow,
  four-petal tail, 5x7 bitmap font, max 16/20-char pill text instead of Segoe UI Variable).
- Only preferred agent tint is used; duplicate-agent collision fallback is not mirrored.
- The stdin reader thread is blocked in `ReadLine` until exit; process termination on app exit
  ends it. If the app process crashes, the pipe closes and the animator sees EOF and exits,
  removing its windows; there is no separate watchdog beyond EOF.
- Each animator cursor owns one 306×168 layered topmost window (for Preview, six); all are
  `WS_EX_TRANSPARENT` and click-through, but topmost layered windows may cover exclusive
  fullscreen games (quiet/game-focus logic in `CursorCompanion` clears them first).
- `config` is implemented in Rust and unit-tested, but the current C# client sends explicit
  `speed`/`dark` on every follow and does not issue `config`; `Preview` remains the only caller
  using a non-default idle timeout (forwarded via `dismiss` after `follow`).
