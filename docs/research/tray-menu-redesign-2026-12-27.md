# Tray click fix and custom tray menu (2026-12-27)

> **Historical notice:** the build described below was the first custom-menu deployment. Its tray
> menu failed on right-click because `TrayMenuWindow` set the unsupported
> `AppWindow.IsShownInSwitchers = false`; the icon disappeared with the app. The menu was then
> redesigned as a dark compact card, the unsupported call and crash path were removed, and tray
> opens stopped using the per-frame native-window flight. Use
> [popup-crash-lag-fix-2026-12-27.md](popup-crash-lag-fix-2026-12-27.md) for the current behavior.
> The file paths, dimensions, color theme, PID/hash and verification results in this historical
> note are superseded.

## Why clicking the tray icon did nothing

There were two silent gates in `HudWindow.Show`:

```csharp
if (ShellApp.QuietMode || ShellApp.GameFocusActive) return;
```

The deployed app was launched with `--background`, so `QuietMode` was true. CS2 also owned the
foreground, so `GameFocusActive` was true. Both the left-click path
(`TrayIcon.IconClicked` -> `CommandBar.ToggleFromIcon`) and the native menu's "Open Command Bar"
(`CommandBar.Toggle()`) reached that return and did nothing — no error, no message. Right-click
alone worked because it was handled entirely by the native `TrackPopupMenuEx` path and never went
through `HudWindow.Show`.

The guard itself is still right for automatic popups, global hotkeys and the voice hook during a
game. The bug was treating an explicit tray click the same as an unsolicited popup.

## Fix: explicit tray actions can open; automatic popups stay guarded

- `HudWindow.Show(..., bool explicitUser = false)`: if QuietMode or GameFocusActive is set and
  `explicitUser` is false, it still returns. With `explicitUser: true`, it opens; if QuietMode was
  active it calls the new `ShellApp.LeaveQuietMode()` first (saves preferences and re-raises
  `QuietStateChanged`, so hotkeys/voice hooks re-arm when the game guard later releases).
- `HudWindow.ToggleFromIcon` passes `explicitUser: true`. This covers both left-clicking the tray
  icon and the custom menu's primary "Open command bar" row (which calls
  `CommandBar.ToggleFromIcon(null)`).
- Hotkeys, voice key, RunBadge and automatic notifications still call `Show` with the default
  `explicitUser: false`; their behaviour during a game/quiet mode is unchanged.
- The tray icon's right-click now raises `MenuRequested`; it no longer builds a native HMENU or
  dispatches Win32 menu commands.

During the rewrite, `TrayIcon.WNDCLASSEX` briefly lost `CharSet = CharSet.Unicode`. With
`RegisterClassExW` that made the class registration fail, so the message window and icon silently
disappeared. It was restored and verified with both window enumeration and
`Shell_NotifyIconGetRect`. The new static test covers the charset requirement.

## Redesigned tray menu

`TrayIcon` now only raises `MenuRequested` and `IconClicked`. `TrayMenuWindow` is a custom themed
WinUI card; the native system context menu is gone.

- **Card:** 324 DIP wide, 16 DIP corners, themed surface/border from the existing design tokens,
  light/dark theme, native rounded region and a tool window that does not enter Alt-Tab.
- **Header:** app icon, `codeSkydive`, green/accent/red service-state dot, the same
  `Supervisor.Summary` status text as before, and the running service version when available.
- **Primary actions:** accent-tinted "Open command bar" and "Stop current task" rows with separate
  keycaps for the registered hotkeys (`Ctrl+Alt+Space`, `Ctrl+Alt+Esc`).
- **Secondary actions:** "Requirements…", "What's New" (when the feed exists), "Settings…",
  update action (title comes from `UpdateCheck.MenuTitle`) and the red "Quit codeSkydive" row.
- **Removed:** "Contact Support…" is gone from the tray menu, along with `SupportRequested` on
  `TrayIcon` and its shell subscription. The in-app Settings support entry is unchanged.
- **Interaction:** rows have hover and focus backgrounds; focus starts on the first row; Up/Down
  moves between rows, Escape hides; clicking away deactivates and hides the menu; clicking a row
  hides the menu before invoking its action. The window is placed above the tray icon (or below it
  when there is no room), clamped to the monitor work area and DPI-scaled, and takes foreground for
  keyboard use.
- **Status/lifecycle:** the window is created lazily on first right-click, reused, and disposed
  with the shell. Status, version, update text, language and "New features" visibility are read
  fresh on every open.

## Files

- `app-win/src/codeSkydive.Win/Shell/TrayIcon.cs` — icon-only message window, Unicode class
  registration, `IconClicked` / `MenuRequested`, modern tooltip update.
- `app-win/src/codeSkydive.Win/Shell/TrayMenuWindow.cs` — custom window, placement, focus, keyboard
  and lifecycle; `TrayMenuWindow.Rows.cs` — header/rows/shortcut chips/theme styling.
- `app-win/src/codeSkydive.Win/Shell/ShellApp.Tray.cs` — lazy menu creation and action callbacks;
  `ShellApp.cs` — explicit `LeaveQuietMode`, tray wiring and disposal; `ShellApp.Tray` removed
  contact-support wiring.
- `app-win/src/codeSkydive.Win/CommandBar/HudWindow.cs` + `HudWindow.Flight.cs` — explicit tray
  open path.
- `app-win/src/codeSkydive.Win/Strings/{en-US,zh-Hans,zh-Hant}/Resources.resw` — `Tray_OpenCommandBar`
  and `Tray_Stop` labels (shortcut is now a separate keycap, not part of the label).
- `test/win-tray-menu.test.js` — contracts for no native HMENU, custom themed menu, no support
  entry, explicit bypass, automatic guard retention and localized labels.
- `docs/onboarding/script.md` / `docs/windows-parity/app-shell.md` — remove the tray contact-support
  expectation and note the intentional Windows custom menu divergence.

## Verification

- New tray contracts: **5/5 passed**.
- Node full suite: **1277 tests, 1270 passed, 0 failed, 7 skipped**, exit 0.
- WinUI Release publish: **0 errors**, 43 existing warnings.
- External HUD self-test: **117/117 passed**.
- Installed tray host window is present: `codeSkydiveTrayHost_35300`
  (HWND `0x3C03DA`), and `Shell_NotifyIconGetRect` reports the registered icon at
  `1611,1032,1643,1080`.
- App `codeSkydive.exe --background` PID `35300`, service PID `37884`,
  `/health` started `2026-12-26T18:14:37.812Z`, ASR loaded at 2026-12-27 02:14:44 local,
  `/agent/input-policy` returns `{mode:"auto", systemInput:"ask"}`. No visible codeSkydive window
  was opened during deployment.
- Installed app / repo build DLL SHA-256:
  `d8b52e8a1656faef85ebc6cbb990b33537e38935ea839faa77ec236dc6d04890`.
- Backups: `pre-tray-ui-20261227-021228` is the last pre-redesign build (known-good tray icon);
  `pre-tray-ui2-20261227-021405` is the intermediate custom-menu build before the Unicode tray
  class fix. Use `pre-tray-ui` if a clean rollback of the tray redesign is needed.
- CS2 owned the foreground throughout the final checks, so the menu/card was not popped up for a
  live visual inspection and the left-click path was not exercised against the game. The tray icon
  registration, window host, tests and build are verified; the next non-game click should show the
  redesigned card and open the command bar even when the app was started with `--background`.
