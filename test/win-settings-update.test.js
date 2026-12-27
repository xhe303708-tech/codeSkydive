// Settings > General "Check for Updates…" must report its outcome. Without a configured update
// feed CheckAsync fails immediately and changes nothing, so a fire-and-forget click looked dead.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
const general = read("app-win/src/codeSkydive.Win/Settings/GeneralPanes.cs");
const updateCheck = read("app-win/src/codeSkydive.Win/Shell/UpdateCheck.cs");
const build = read("app-win/build.ps1");
const hudFocus = read("app-win/src/codeSkydive.Win/CommandBar/HudFocus.cs");
const windowChrome = read("app-win/src/codeSkydive.Win/Shell/WindowChrome.cs");
const shellWindows = read("app-win/src/codeSkydive.Win/Shell/ShellApp.Windows.cs");
const settingsPane = read("app-win/src/codeSkydive.Win/Settings/SettingsPane.cs");
const configStore = read("app-win/src/codeSkydive.Win/Shell/ConfigStore.cs");
const modelPane = read("app-win/src/codeSkydive.Win/Settings/ModelPane.cs");
const openCodePicker = read("app-win/src/codeSkydive.Win/Settings/OpenCodeModelPicker.cs");
const hudWindow = read("app-win/src/codeSkydive.Win/CommandBar/HudWindow.cs");
const hudWire = read("app-win/src/codeSkydive.Win/CommandBar/HudWindow.Wire.cs");
const openCodeCli = read("app-win/src/codeSkydive.Win/Shell/OpenCodeCli.cs");
const voiceTts = read("app-win/src/codeSkydive.Win/Settings/VoiceTtsPane.cs");
const ttsStrings = read("app-win/src/codeSkydive.Win/Strings/TtsStrings.cs");

test("the settings check-for-updates button uses the reporting action, not a silent CheckAsync", () => {
  assert.match(general, /updates\.MenuActionAsync\(\)/);
  assert.doesNotMatch(general, /() => _ = updates\.CheckAsync\(\)/);
});

test("a second update click while checking does not report a failure", () => {
  assert.match(updateCheck, /if \(_checking\) return;[\s\S]*?var answered = await CheckAsync\(\);/);
});

test("build.ps1 stamps the package.json version when no -Version is passed", () => {
  assert.match(build, /if \(-not \$Version\) \{[\s\S]*?package\.json[\s\S]*?ConvertFrom-Json/);
  assert.match(build, /\$versionArgs = @\("-p:Version=\$Version"\)/);
});

test("codeSkydive windows take the foreground and release a game's cursor confinement when activated", () => {
  // A fullscreen game can leave ClipCursor at a 1x1 rect after Alt-Tab; the visible Settings window then
  // receives no pointer input. Window.Activate alone is also refused while another app owns the foreground.
  assert.match(hudFocus, /ClipCursor\(0\)/);
  assert.match(hudFocus, /public static void TakeForeground\(nint hwnd\)\s*\{\s*ReleaseCursorClip\(\);/);
  assert.match(hudFocus, /keybd_event\(VkMenu, 0, 0, UIntPtr\.Zero\)/);
  assert.match(hudFocus, /SetWindowPos\(hwnd, HwndTopmost/);
  assert.match(hudFocus, /ShowWindow\(fg, SwMinimize\)/);
  assert.match(hudFocus, /public static void TakeOverFromFullscreen\(nint hwnd\)/);
  assert.match(windowChrome, /window\.Activated \+= \(_, _\) => codeSkydive\.CommandBar\.HudFocus\.ReleaseCursorClip\(\)/);
  assert.match(windowChrome, /public static void Activate\(Window window\)\s*\{\s*window\.Activate\(\);\s*codeSkydive\.CommandBar\.HudFocus\.TakeOverFromFullscreen\(/);
  assert.match(shellWindows, /WindowChrome\.Activate\(_settings\)/);
});

test("the settings sidebar no longer lists a Contact Support action row", () => {
  assert.doesNotMatch(settingsPane, /new\(SettingsPaneId\.Support/);
  assert.doesNotMatch(settingsPane, /\[SettingsPaneId\.Support\]/);
});

test("the General settings page no longer shows the contact-support help section", () => {
  assert.doesNotMatch(general, /General_HelpSection|Menu_ContactSupport/);
});

test("Windows offers OpenCode CLI as a decider with install/use controls", () => {
  assert.match(configStore, /Deciders = \["auto", "mcp", "opencode", "local"\]/);
  assert.match(configStore, /OpencodeModel/);
  assert.match(modelPane, /Model_OpenCodeSection/);
  assert.match(modelPane, /OpenCodeCli\.VersionAsync\(\)/);
  assert.match(modelPane, /OpenCodeCli\.InstallAsync\(\)/);
  assert.match(modelPane, /OpenCodeCli\.ListModelsAsync\(\)/);
  assert.match(modelPane, /OpenCodeCli\.LoginAsync\(\)/);
  assert.match(modelPane, /root\.Children\.Insert\(0, OpenCodeSection/);
  assert.match(modelPane, /new OpenCodeModelPicker\(/);
  assert.match(modelPane, /Agent_OpenCode/);
  assert.match(modelPane, /section\.Children\.Add\(status\);/);
  assert.match(openCodeCli, /ParseModels/);
  assert.match(openCodeCli, /auth login/);
  assert.match(openCodePicker, /Model_OpenCodeSearch/);
  assert.match(openCodePicker, /Model_OpenCodeNoMatches/);
  assert.match(openCodePicker, /AddHeader\(Loc\.T\("Model_OpenCodeFreeTitle"\)\)/);
  assert.match(openCodePicker, /Model_OpenCodeProviderAccount/);
  assert.match(openCodePicker, /AddRow\(null, Loc\.T\("Model_OpenCodeDefault"\)/);
  assert.match(openCodePicker, /Glyph = "\\uE73E"/);
  assert.doesNotMatch(modelPane, /freeHost|accountHost|ModelButton\(/);
  for (const lang of ["en-US", "zh-Hans", "zh-Hant"]) {
    const table = read(`app-win/src/codeSkydive.Win/Strings/${lang}/Resources.resw`);
    assert.match(table, /Model_OpenCodeFreeTitle/, lang);
    assert.match(table, /Model_OpenCodeLogin/, lang);
  }
});

test("Windows TTS model cards toggle 使用/取消使用", () => {
  assert.match(voiceTts, /Tts_ModelUnuse/);
  assert.match(voiceTts, /ToggleModelUseAsync/);
  assert.match(voiceTts, /RenderModels\(/);
  assert.match(ttsStrings, /"Tts_ModelUnuse"\] = "取消使用"/);
  assert.match(ttsStrings, /"Tts_ModelUnuse"\] = "Stop using"/);
});

test("a finished task leaves the command bar available for the next instruction", () => {
  assert.match(hudWindow, /collapsedForRun/);
  assert.match(hudWindow, /public void Toggle\(\)[\s\S]*?visible && HudWin32\.GetForegroundWindow\(\) == hwnd\) Hide\(\)/);
  assert.match(hudWindow, /collapsedForRun = false;[\s\S]*?public void Hide\(\)/);
  assert.match(hudWire, /collapsedForRun = true;[\s\S]*?HideForRun\(\);/);
  assert.match(hudWire, /Model\.RunEnded[\s\S]*?Show\(takeKey: false\)/);
});
