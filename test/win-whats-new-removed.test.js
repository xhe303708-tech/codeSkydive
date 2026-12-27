// The Windows app no longer ships the What's New surface: no window, tray row, protocol route,
// startup auto-pop or packaged feed. The macOS app keeps its own release-notes feed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
const shell = read("app-win/src/codeSkydive.Win/Shell/ShellApp.cs");
const windows = read("app-win/src/codeSkydive.Win/Shell/ShellApp.Windows.cs");
const tray = read("app-win/src/codeSkydive.Win/Shell/ShellApp.Tray.cs");
const menu = read("app-win/src/codeSkydive.Win/Shell/TrayMenuWindow.cs");
const rows = read("app-win/src/codeSkydive.Win/Shell/TrayMenuWindow.Rows.cs");
const prefs = read("app-win/src/codeSkydive.Win/Shell/AppPrefs.cs");
const project = read("app-win/src/codeSkydive.Win/codeSkydive.Win.csproj");
const strings = ["en-US", "zh-Hans", "zh-Hant"]
  .map((lang) => read(`app-win/src/codeSkydive.Win/Strings/${lang}/Resources.resw`));

test("the Windows app has no What's New window or feed", () => {
  assert.equal(existsSync(new URL("../app-win/src/codeSkydive.Win/Shell/WhatsNewWindow.cs", import.meta.url)), false);
  assert.equal(existsSync(new URL("../app-win/src/codeSkydive.Win/Shell/WhatsNewFeed.cs", import.meta.url)), false);
  assert.doesNotMatch(project, /WhatsNew/);
});

test("no Windows startup, tray, protocol or preference path can open What's New", () => {
  for (const source of [shell, windows, tray, menu, rows, prefs]) {
    assert.doesNotMatch(source, /WhatsNew|whatsNew|whats-new|whatsnew/i);
  }
  for (const resw of strings) assert.doesNotMatch(resw, /WhatsNew|Menu_WhatsNew/);
});
