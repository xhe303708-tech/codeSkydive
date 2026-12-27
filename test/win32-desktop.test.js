import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { windowsDesktopApps } from "../src/platform/win32-desktop.js";

test("Windows desktop lookup uses both desktop folders, exact/prefix and a unique fuzzy match", () => {
  const root = mkdtempSync(join(tmpdir(), "cs-desktop-"));
  const user = join(root, "user");
  const common = join(root, "public");
  mkdirSync(user, { recursive: true });
  mkdirSync(common, { recursive: true });
  try {
    writeFileSync(join(user, "完美世界竞技平台.lnk"), "");
    writeFileSync(join(common, "完美世界竞技平台.lnk"), "");
    writeFileSync(join(common, "完美世界助手.lnk"), "");
    writeFileSync(join(common, "微信.lnk"), "");
    writeFileSync(join(common, "哔哩哔哩.url"), "");
    writeFileSync(join(common, "报告.txt"), "");
    const lookup = windowsDesktopApps({ dirs: [user, common], now: () => 0, resolveTarget: () => null });
    assert.equal(lookup("完美世界竞技平台").path, join(user, "完美世界竞技平台.lnk"));
    assert.equal(lookup("完美世界进行平台").path, join(user, "完美世界竞技平台.lnk"));
    assert.equal(lookup("微信").path, join(common, "微信.lnk"));
    assert.equal(lookup("哔哩").name, "哔哩哔哩");
    assert.equal(lookup("报告"), null);
    assert.equal(lookup("完美世界"), null, "two matching apps are ambiguous");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Windows desktop lookup keeps the spoken label but can use the shortcut's real executable name", () => {
  const root = mkdtempSync(join(tmpdir(), "cs-desktop-target-"));
  try {
    writeFileSync(join(root, "微信.lnk"), "");
    const lookup = windowsDesktopApps({ dirs: [root], now: () => 0, resolveTarget: () => "C:\\Program Files\\Tencent\\WeChat.exe" });
    assert.deepEqual(
      (({ app, label, path, target }) => ({ app, label, path, target }))(lookup("微信")),
      { app: "WeChat", label: "微信", path: join(root, "微信.lnk"), target: "C:\\Program Files\\Tencent\\WeChat.exe" },
    );
    assert.equal(lookup("微信").label, "微信");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
