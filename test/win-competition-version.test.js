// The competition build is distributed directly. Its user-facing label is "比赛测试版本 0.01",
// while package/build metadata keeps a numeric semver. "Check for Updates" must answer from the
// label and never make a network request or show the generic connection error.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
const pkg = JSON.parse(read("package.json"));
const lock = JSON.parse(read("package-lock.json"));
const main = read("app-win/src/codeSkydive.Win/Shell/UpdateCheck.cs");
const competition = read("app-win/src/codeSkydive.Win/Shell/UpdateCheck.Competition.cs");
const resw = ["en-US", "zh-Hans", "zh-Hant"]
  .map((lang) => read(`app-win/src/codeSkydive.Win/Strings/${lang}/Resources.resw`));

test("the competition label is used by the app while the package keeps a numeric semver", () => {
  assert.equal(pkg.version, "0.0.1");
  assert.equal(pkg.versionLabel, "比赛测试版本 0.01");
  assert.equal(lock.version, "0.0.1");
  assert.equal(lock.packages[""].version, "0.0.1");
  assert.match(read("src/version.js"), /VERSION_LABEL/);
  assert.match(read("src/http.js"), /versionLabel: VERSION_LABEL/);
  assert.match(read("app-win/src/codeSkydive.Win/codeSkydive.Win.csproj"), /<InformationalVersion>比赛测试版本 0\.01<\/InformationalVersion>/);
});

test("Check for Updates reports the competition label without touching the feed", () => {
  assert.match(competition, /CompetitionBuild = true/);
  assert.match(competition, /CompetitionVersion = "比赛测试版本 0\.01"/);
  assert.match(competition, /public static string Current => CompetitionBuild \? CompetitionVersion : NumericVersion/);
  assert.match(competition, /static void ShowCompetitionVersion\(\)/);
  assert.match(competition, /MessageBox\(0, Current, Loc\.T\("Update_CompetitionTitle"\)/);
  assert.match(competition, /MbOk \| MbIconInformation \| MbSetForeground \| MbTopmost/);
  assert.match(main, /MbTopmost = 0x40000/);
  assert.match(competition, /WriteCompetitionResult\(string\? resultPath\)/);
  assert.match(main, /if \(CompetitionBuild\) \{ WriteCompetitionResult\(resultPath\); return; \}/);
  assert.match(main, /if \(CompetitionBuild \|\| _checking \|\| IsBusy\) return false;/);
  assert.match(main, /if \(CompetitionBuild\) \{ ShowCompetitionVersion\(\); return; \}/);
  assert.match(main, /UserAgent\.ParseAdd\(\$"codeSkydive-Windows\/\{NumericVersion\}"\)/);
  assert.doesNotMatch(main, /ErrorMessage = Loc\.T\("Update_Failed"\)/);
});

test("all three shipped languages title the competition version dialog", () => {
  for (const strings of resw) assert.match(strings, /<data name="Update_CompetitionTitle" xml:space="preserve">/);
  assert.match(resw[1], /<data name="Update_CompetitionTitle" xml:space="preserve"><value>比赛测试版本<\/value>/);
  assert.match(resw[2], /<data name="Update_CompetitionTitle" xml:space="preserve"><value>比賽測試版本<\/value>/);
});

test("user-visible version rows and the tray use the competition label", () => {
  assert.match(read("app-win/src/codeSkydive.Win/Settings/GeneralPanes.cs"), /UpdateCheck\.Current/);
  assert.match(read("app-win/src/codeSkydive.Win/Settings/SystemPanes.cs"), /h\?\.VersionLabel \?\? UpdateCheck\.Current/);
  assert.match(read("app-win/src/codeSkydive.Win/Settings/SettingsWindow.cs"), /UpdateCheck\.Current/);
  assert.match(read("app-win/src/codeSkydive.Win/Shell/ShellApp.Tray.cs"), /version: \(\) => UpdateCheck\.Current/);
  const tray = read("app-win/src/codeSkydive.Win/Shell/TrayMenuWindow.Rows.cs");
  assert.match(tray, /char\.IsDigit\(versionLabel\[0\]\)/);
});
