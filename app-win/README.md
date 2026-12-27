# codeSkydive for Windows

Native WinUI 3 desktop app for codeSkydive on Windows 10 (19041+) and Windows 11.

## Layout

| Path | Role |
|---|---|
| `codeSkydive.Win.sln` | Visual Studio / dotnet solution |
| `build.ps1` | Restore, build, and publish self-contained output to `build/` |
| `src/codeSkydive.Win/Design/` | Liquid glass primitives, tokens, motion, and generic controls |
| `src/codeSkydive.Win/CommandBar/` | Command bar window, voice/text input, and agent loop UI |
| `src/codeSkydive.Win/Companion/` | Click-through cursor companion overlay |
| `src/codeSkydive.Win/Shell/` | Tray icon, single-instance bridge, `codeskydive://` protocol, service supervisor, onboarding and settings shell windows |
| `src/codeSkydive.Win/Settings/` | Sidebar settings window and config/requirements panes |
| `src/codeSkydive.Win/Onboarding/` | Three-page onboarding flow |
| `src/codeSkydive.Win/Strings/` | `.resw` localization tables (`en-US`, `zh-Hans`, `zh-Hant`) |

## Build

Requires Windows 10 19041+ and .NET 10 SDK (no Visual Studio required):

```powershell
.\build.ps1
# Self-contained output lands in .\build\codeSkydive.exe
```

Options:

- `-Configuration Debug|Release` (default: `Release`)
- `-Platform x64|ARM64` (default: `x64`)
- `-Version` (default: the root `package.json` version, stamped into the exe for the update check)
- `-NoPublish` (build only, skip self-contained publish)
- `-Clean` (remove `build/`, `bin/`, and `obj/` first)

## Command bar glass

The command bar, its pills and its cards are refractive liquid glass (`CommandBar/LiquidGlass.cs`, look in
`LiquidGlassLook.cs`, pointer light in `GlassLight.cs`): WinUI.LiquidGlass over a live copy of the desktop. Cards of
body text (output, Agent and voice menus) take a denser tint so white text stays at 4.5:1 or better over a white
window. `CommandBar/GlassPolicy.cs` steps down to the blur backdrop when transparency effects are off, a high-contrast
theme or energy saver is on, the session is Remote Desktop, or the display runs on a software adapter; with
transparency off or high contrast the glass is a solid fill.

| Variable | Effect |
|---|---|
| `CODESKYDIVE_LIQUID_GLASS=0` | Blur backdrop only |
| `CODESKYDIVE_LIQUID_GLASS=1` | Liquid glass even where the policy would step down (tests) |
| `CODESKYDIVE_GLASS_TUNE="Name=value;…"` | Overrides LiquidGlassBrush properties by name; `Bar.` or `Reading.` limits one to the bar or the cards; `XamlRim=0` drops the XAML rim |
| `CODESKYDIVE_GLASS_TRACE=1` | Appends glass decisions to `liquid-glass.log` in the log dir |
