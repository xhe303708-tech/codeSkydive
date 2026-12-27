// Contracts for the custom tray menu and the explicit-open path. The old native HMENU silently did
// nothing while QuietMode/game focus was active, and exposed the contact-support entry.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
const tray = read("app-win/src/codeSkydive.Win/Shell/TrayIcon.cs");
const menu = read("app-win/src/codeSkydive.Win/Shell/TrayMenuWindow.cs");
const rows = read("app-win/src/codeSkydive.Win/Shell/TrayMenuWindow.Rows.cs");
const shell = read("app-win/src/codeSkydive.Win/Shell/ShellApp.cs");
const shellTray = read("app-win/src/codeSkydive.Win/Shell/ShellApp.Tray.cs");
const hud = read("app-win/src/codeSkydive.Win/CommandBar/HudWindow.cs");
const flight = read("app-win/src/codeSkydive.Win/CommandBar/HudWindow.Flight.cs");

test("the tray icon raises a custom menu request instead of building a Win32 HMENU", () => {
  assert.match(tray, /public event Action<\(int X, int Y\)\?>\? MenuRequested/);
  assert.match(tray, /MenuRequested\?\.Invoke\(TrayAnchor\.Centre\(_hwnd, 1\)\)/);
  assert.match(tray, /\[StructLayout\(LayoutKind\.Sequential, CharSet = CharSet\.Unicode\)\]\s+private struct WNDCLASSEX/);
  assert.doesNotMatch(tray, /CreatePopupMenu|TrackPopupMenuEx|ShowContextMenu|AppendMenu/);
  assert.doesNotMatch(tray, /SupportRequested|Menu_ContactSupport/);
});

test("the tray menu is a themed WinUI card with status, primary actions and no contact support", () => {
  assert.match(menu, /internal sealed partial class TrayMenuWindow/);
  assert.match(menu, /CornerRadius = new CornerRadius\(16\)/);
  assert.match(menu, /WindowActivationState\.Deactivated/);
  assert.match(menu, /VirtualKey\.Escape/);
  assert.match(menu, /VirtualKey\.Down or VirtualKey\.Up/);
  assert.match(menu, /HudFocus\.TakeForeground\(_hwnd\)/);
  assert.match(menu, /HudWin32\.CreateRoundRectRgn/);
  assert.doesNotMatch(menu, /\.IsShownInSwitchers\s*=/);
  assert.match(menu, /RequestedTheme = ElementTheme\.Dark/);
  assert.match(menu, /TraySurfaceBrush/);
  assert.match(rows, /TrayAccentBrush/);
  assert.match(rows, /TrayDangerBrush/);
  assert.match(rows, /Tray_OpenCommandBar/);
  assert.match(rows, /Tray_Stop/);
  assert.match(rows, /Menu_Requirements/);
  assert.doesNotMatch(rows, /Menu_WhatsNew/);
  assert.doesNotMatch(shellTray, /whatsNew:|hasWhatsNew:/);
  assert.match(rows, /Menu_Settings/);
  assert.match(rows, /_updateTitle\(\)/);
  assert.match(rows, /Menu_Quit/);
  assert.doesNotMatch(rows, /ContactSupport|Support/);
  assert.match(rows, /_status\(\)/);
  assert.match(rows, /_version\(\)/);
});

test("the tray menu opens without pre-show measure, survives duplicate right clicks and never kills the app", () => {
  assert.doesNotMatch(menu, /_card\.Measure/);
  assert.match(menu, /BaseHeightDip \+ _focusable\.Count \* RowHeightDip/);
  assert.match(menu, /Interval = TimeSpan\.FromMilliseconds\(90\)/);
  assert.match(menu, /HudWin32\.GetForegroundWindow\(\) != _hwnd/);
  assert.match(menu, /if \(_card\.XamlRoot is not \{ \} root\) return;/);
  assert.match(shellTray, /if \(_trayMenu is \{ IsVisible: true \}\) return;/);
  assert.match(shellTray, /catch \(Exception ex\)[\s\S]*?CrashLog\.Write\("tray-menu", ex\)/);
  assert.doesNotMatch(shellTray, /_trayMenu is \{ IsVisible: true \}\)\s*\{\s*_trayMenu\.Hide\(\)/);
  assert.match(rows, /CrashLog\.Write\("tray-menu-action", ex\)/);
  const banner = read("app-win/src/codeSkydive.Win/Shell/UpdateBanner.cs");
  assert.doesNotMatch(banner, /\.IsShownInSwitchers\s*=/);
});

test("tray actions use the custom menu and explicit tray clicks can open the command bar", () => {
  assert.match(shell, /_tray\.IconClicked \+= anchor => _dispatcher\.TryEnqueue\(\(\) => CommandBar\.ToggleFromIcon\(anchor\)\)/);
  assert.match(shell, /_tray\.MenuRequested \+= anchor => _dispatcher\.TryEnqueue\(\(\) => ToggleTrayMenu\(anchor\)\)/);
  assert.doesNotMatch(shell, /SupportRequested|ContactSupport/);
  assert.match(shellTray, /new TrayMenuWindow\(/);
  assert.match(shellTray, /openBar: \(\) => CommandBar\.ToggleFromIcon\(null\)/);
  assert.match(shellTray, /status: \(\) => Supervisor\.Summary/);
  assert.match(shellTray, /updates: \(\) => _ = _updates\.MenuActionAsync\(\)/);
  assert.doesNotMatch(shellTray, /ContactSupport|Support/);
  assert.match(flight, /Show\(takeKey: true, anchor: null, explicitUser: true\)/);
  assert.match(flight, /flight\.Retarget\(null\)/);
  assert.doesNotMatch(flight, /Show\(takeKey: true, anchor, explicitUser: true\)/);
  assert.match(flight, /if \(flight\.IsLanding \|\|/);
});

test("quiet mode and game focus still suppress automatic HUD pops, but explicit tray opens bypass them", () => {
  assert.match(shell, /public static void LeaveQuietMode\(\)/);
  assert.match(shell, /QuietMode = false;[\s\S]*?RaiseQuietStateChanged\(\);/);
  assert.match(hud, /public void Show\(bool takeKey = true, bool listenOnOpen = true\) => Show\([^;]+explicitUser: false\)/);
  assert.match(hud, /public void Show\(bool takeKey, \(int X, int Y\)\? anchor, bool listenOnOpen = true, bool explicitUser = false\)/);
  assert.match(hud, /if \(!explicitUser\) return;[\s\S]*?ShellApp\.LeaveQuietMode\(\)/);
});

test("the redesigned tray menu strings exist in all shipped Windows languages", () => {
  for (const language of ["en-US", "zh-Hans", "zh-Hant"]) {
    const table = read(`app-win/src/codeSkydive.Win/Strings/${language}/Resources.resw`);
    assert.match(table, /name="Tray_OpenCommandBar"/, language);
    assert.match(table, /name="Tray_Stop"/, language);
  }
});
