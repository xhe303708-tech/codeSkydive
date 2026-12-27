# DSH CUA feedback UI port (2026-12-27)

Follow-up to the motion-only card pass: the virtual pointer was still a codeSkydive drawing, not the
full Computer Use feedback UI. This pass brings over the complete DSH CUA animation runtime from
`@deepseek-ai/dsh-cua-animations` version `0.4.0-rc.1` (Copyright (c) 2026 DeepSeek, MIT License).

## What was copied

The vendored runtime lives in `vendor/cua-animator/` with the upstream `LICENSE`, build record and
provenance README. It is the upstream Windows native animator packaged in DSH Desktop; the only
changes are executable/config/auxiliary file names for codeSkydive and the hint copy sent through
the protocol. It runs on .NET Framework 4.8, which ships with supported Windows versions.

Included behavior and visual UI (all upstream native code, not reimplemented approximations):

- cobalt-blue virtual pointer artwork, arrival curve, body rotation/stretch and idle glow breathing
- click press animation, expanding ripple and double-click ripple; held clicks
- drag grip, slide and dashed tether to the destination
- cobalt target-window border with the DSH entrance/glow animation and following of window move/resize
- hint pill above the lower rim, full/short variants by window width, running timeout and paused state
- multi-owner tracking, 30 s pointer stay, 60 s border stay, one-second fade-out, DPI/window tracking
  and the DSH reduced-motion static presentation

The hint text is configured by codeSkydive as `codeSkydive is operating` / `Operating` in English and
`codeSkydive 正在操作` / `操作中` in Chinese, so no DSH branding appears in the visible pill.

## Integration

- **`DshCuaAnimatorClient`** (`Companion/DshCuaAnimatorClient.cs`) starts
  `cua-animator/codeskydive-cua-animator.exe`, sends the upstream JSON-line protocol
  (`configure`, `point`, `settle`, `clear`) and continuously drains stdout/stderr. It tracks owners so
  quiet mode / game focus / run end can clear exactly the active overlays.
- **`CursorCompanion`** (`Companion/CursorCompanion.cs`) now prefers the DSH animator. It sends one
  pointer gesture per step: click with count 1 or 2, drag with its destination, move for scroll/hover,
  and settle for non-pointer window operations. The approach event is a pre-glide hint for the old
  cursor only; the DSH click gesture already carries the complete move, press and ripple. The legacy
  `codeskydive-native.exe --animator` and in-process cursors remain as fallbacks and are cleared when
  the DSH animator takes over, so nothing is drawn twice.
- **`CuaTargetResolver`** (`Companion/CuaTargetResolver.cs`) prefers the HWND/frame on the step event,
  falling back to the first eligible top-level window under the screen point. It skips codeSkydive's
  own windows, tool/transparent overlay windows and the shell. Window-relative coordinates are physical
  pixels, matching the animator's DSH cue format and the helper's DWM extended frame bounds.
- **Step metadata** now travels from the executor to the HUD: `window` (HWND), `window_frame`, `to`,
  `count` and `hold_ms`. `src/step.js` adds them for resolved planner steps; `src/engine.js` passes
  click count/hold and drag destination; `src/agent/run-tools.js` includes the mark-click window;
  `src/agent/local-visual.js` / fast-open/fast-web include the opened browser/app HWND and frame;
  fast-web refreshes that target after the page is confirmed so the pointer follows the final window.
- **Localization**: `Cua_Operating` and `Cua_OperatingShort` were added to en-US, zh-Hans and zh-Hant.
- **Packaging**: `codeSkydive.Win.csproj` copies `vendor/cua-animator/**` into `cua-animator/` beside
  the app, both in build output and publish/install output.

When the user's motion preference is off, the animator receives `reducedMotion: true` and uses DSH's
static pointer/border presentation instead of hiding the feedback entirely. Quiet mode and game focus
still clear every overlay immediately.

## Verification

- Node full suite: **1272 tests, 1265 passed, 0 failed, 7 skipped**, exit 0, with the deployed service
  running; App and service remained healthy after the suite.
- New `test/cua-animator-ui.test.js`: vendor/license/packaging contracts, companion/client protocol
  contracts, step metadata contracts and a real animator protocol smoke test (invalid window handle,
  no overlay created) — all pass.
- WinUI Release publish: **0 errors**, 43 existing warnings.
- External HUD self-test: **117/117 passed**.
- C# `DshCuaAnimatorClient` harness against a logging fake animator: configure, click point, settle,
  drag point, explicit settle, delayed clear and disposal all produced the expected JSON; exit 0.
- Same harness against the real vendored DSH animator: exit 0, no animator process left running.
- Installed `cua-animator` smoke: configure + clear replies both successful, process exits 0, no
  overlay/process remains.

## Deployment state

- Installed app and repo build DLL SHA-256:
  `ebacc7454716d90535a32b879f6491bfe976f1ac22627c4b22d412a60a87c1c4`.
- Vendored animator executable SHA-256 (installed, repo and app build):
  `7ae376c933790af5945fb62f5cdce317afdbdeee5e1074796574e7e25ecc8cb9`; 22 files in the installed
  `cua-animator/` directory. The original upstream build record is kept in
  `codeskydive-cua-animator.json`.
- Background App PID `24200` (`codeSkydive.exe --background`), service PID `34596` on
  `127.0.0.1:18790` (restarted once more to load the final fast-web refresh), ASR loaded at
  2026-12-27 01:53:27 local, `/health` healthy,
  `/agent/input-policy` returns `{mode:"auto", systemInput:"ask"}` and no visible codeSkydive window
  exists. The installed backend helper binary is unchanged (`39d46e70...`); the service's native
  helper is running (PID `23156` at the final check) and no CUA animator process is running until an
  overlay is needed.
- Pre-deployment backup:
  `%LOCALAPPDATA%\codeSkydive\backups\pre-cua-ui-20261227-015120\`.
- CS2 still owned the foreground throughout deployment. The on-screen DSH border/pointer was therefore
  not popped up for a live visual check; the upstream runtime, protocol, packaging and real animator
  process were all verified without creating a visible overlay. The background launch is quiet mode:
  double-click the desktop shortcut to leave quiet mode before testing "打开浏览器" or any agent click.
