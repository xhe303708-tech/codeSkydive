# Popup crash, tray menu redesign and animation lag fix (2026-12-27)

## What the user reported

The tray popup animation was visibly janky, and right-clicking the app made its tray icon disappear.
The supplied screenshot showed `打开汽水音乐` / `退出`, which is **SodaMusic's own tray menu**, not
codeSkydive's. `SodaMusic.exe` was running. When codeSkydive crashed on right-click, its tray icon
vanished and the neighbouring SodaMusic icon/menu was left visible.

There were no codeSkydive processes or tray host when this was first investigated, and `crash.log`
had no normal exit line for the last app instance. That matched a process terminated by an
unhandled exception on the tray thread.

## Crash root cause

The newly added custom tray menu constructed a WinUI `Window` and set
`_window.AppWindow.IsShownInSwitchers = false` before the first show. On this Windows build that
call throws:

```text
System.NotImplementedException: 尚未实现
SetShownInSwitchers failed.
  at Microsoft.UI.Windowing.AppWindow.set_IsShownInSwitchers(Boolean)
  at codeSkydive.Win.Shell.TrayMenuWindow..ctor(...)
  at codeSkydive.Win.Shell.ShellApp.ToggleTrayMenu(...)
```

The call was unnecessary: the window already uses `WS_EX_TOOLWINDOW`, which keeps it out of
Alt-Tab and the taskbar. The same unsupported call was also removed from the update banner.

`ShellApp.ToggleTrayMenu` now wraps construction and showing in `try/catch`, logs
`CrashLog.Write("tray-menu", ex)` and discards the failed menu. Individual row actions are also
guarded and log `tray-menu-action`. A menu failure can no longer terminate the tray app.

### Reproduction

An isolated hidden Windows desktop started a test instance with `--background --allow-multiple`
and posted `WM_TRAYICON` / `WM_RBUTTONUP`. The pre-fix instance (PID 7772) remained alive only
because the new catch blocked the exception, but the menu did not become visible and the log
contained the `SetShownInSwitchers` stack above.

After removing the call, the hidden-desktop run (PID 15508) reported:

```text
processExitCode=259 (still active)
menu visible=True rect=1620,649,300x365
menuCount=1
newTrayMenuErrors=none
```

The test instance was then stopped and its desktop closed. The main instance was untouched.

## Animation lag root cause and fix

The tray-open command bar used `PanelFlight`, a UI-thread `DispatcherQueueTimer` that moved the
native window with `SetWindowPos` on every 16 ms tick and rebuilt the glass backdrop shapes every
frame. The result card's `OutputFloat.Motion` used the same kind of per-frame timer to move its
native window with `SetWindowPos` / `SetWindowY`. Both force UI-thread work and a DWM update every
frame, which is visible when the compositor is also drawing a game.

- `HudWindow.ToggleFromIcon` now opens and closes the command bar in place through the existing
  GPU-composited `PlayAppearFade` / `PlayDisappearFade` Storyboards. It passes `anchor: null` and
  calls `flight.Retarget(null)`. `PanelFlight` remains in the codebase but the tray click no
  longer launches its native-window flight.
- `OutputFloat.Motion` now animates only `contentHost.Opacity` with a XAML `Storyboard` and
  `DoubleAnimation` (entrance 220 ms, layout 160 ms, dismissal 130 ms). It no longer references
  `SetWindowPos`, `SetWindowY`, `DispatcherQueueTimer`, or moves the native window per frame.
  `FadeFrame`, expiry, cancellation and hide cleanup retain their previous contract.

## Redesigned tray menu

The menu is a dark, compact WinUI card that deliberately follows the screenshot's visual
language while staying a codeSkydive menu:

- 300 DIP wide with 38 DIP action rows and a deterministic height
  (`BaseHeightDip + rows × RowHeightDip`); no pre-show `Measure`.
- Surface `#1E1E20`, outline `#3A3A3C`, ink `#F5F5F7`, secondary `#AEAEB2`, hover `#3A3A3C`,
  accent `#0A84FF`, danger `#FF453A`. Forced dark theme for consistent contrast.
- Header: app icon, `codeSkydive`, service-status dot and `Supervisor.Summary`, version when
  available.
- Actions, in order: **Open command bar** (accent row, hotkey keycap), **Stop current task**
  (stop keycap), **Requirements…**, **What's New** when available, **Settings…**, update action
  from `UpdateCheck.MenuTitle`, and red **Quit codeSkydive**.
- **Contact Support is removed** from the tray menu. The rest of the settings support entry is
  unchanged.
- Rows expose hover/focus states and run their action inside a `try/catch` after hiding the menu.
  Up/Down move focus, Escape hides, clicking a row invokes it.
- The menu tolerates duplicate right-click notifications: while already visible it stays open.
  A 90 ms deactivation grace period checks that foreground is no longer the menu window before
  hiding, avoiding transient focus loss closing the card immediately. Rows refresh status,
  version, update text, language and conditional entries on every open.
- The menu is created lazily, reused, and disposed with the shell. `AppWindow.Hide` remains guarded.

## Files

- `app-win/src/codeSkydive.Win/CommandBar/HudWindow.Flight.cs` — in-place tray open/close.
- `app-win/src/codeSkydive.Win/CommandBar/OutputFloat.Motion.cs` — GPU opacity Storyboard.
- `app-win/src/codeSkydive.Win/Shell/TrayMenuWindow.cs`,
  `TrayMenuWindow.Rows.cs` — dark menu, layout, controls and guards.
- `app-win/src/codeSkydive.Win/Shell/ShellApp.Tray.cs` — duplicate-click guard and crash containment.
- `app-win/src/codeSkydive.Win/Shell/UpdateBanner.cs` — remove the same unsupported switcher call.
- `test/win-tray-menu.test.js`, `test/win-output-card.test.js` — updated behavior and performance
  contracts.

## Verification and deployment

- Focused tray/output tests: **12/12 passed**; `win-browser-offer` also passed in the combined
  focused run.
- Node full suite: **1280 tests, 1273 passed, 0 failed, 7 skipped**, exit 0.
- External HUD self-test: **117/117 passed**.
- WinUI Release build and publish: **0 errors**, 43 existing analyzer warnings.
- Installed app / repo build DLL SHA-256:
  `f2fde81e8415f700d7c16ee09f4d937eef9dbf8825b2d90e90185d66658bca39`.
- Background app PID `33952`, service PID `46220`, voice worker PID `49416`; `/health` started
  `2026-12-26T19:44:19.223Z`, ASR loaded `2026-12-26T19:44:26.286Z`; `/agent/input-policy`
  returned `{mode:"auto", systemInput:"ask"}`.
- Final visibility check was the isolated hidden-desktop test above because CS2 owned the
  foreground on the active desktop. No live popup was forced over the game.
- Pre-deployment backup:
  `%LOCALAPPDATA%\codeSkydive\backups\pre-popup-fix-20261227-034346\`. For a rollback before the
  custom tray menu redesign, use `pre-tray-ui-20261227-021228\`.
- No git commit was created; the working tree remains uncommitted.
