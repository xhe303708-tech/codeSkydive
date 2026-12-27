import { test } from "node:test";
import assert from "node:assert/strict";
import { desktopIcon, resetDesktopIcons } from "../src/platform/win32-desktop-icon.js";

test("the desktop icon probe returns its cached screen target and rejects unknown labels", async () => {
  resetDesktopIcons();
  let calls = 0;
  const run = (cmd, args, opts, done) => {
    calls++;
    assert.equal(cmd, "powershell.exe");
    assert.equal(opts.env.CODESKYDIVE_ICON_NAME, "完美世界竞技平台");
    done(null, "完美世界竞技平台\t266\t275\t66086\t0\t0\t1920\t1080\n", "");
  };
  const first = await desktopIcon("完美世界竞技平台", { run, platform: "win32", now: () => 0 });
  assert.deepEqual(first, { name: "完美世界竞技平台", x: 266, y: 275, window: 66086,
    frame: { x: 0, y: 0, width: 1920, height: 1080 } });
  const second = await desktopIcon("完美世界竞技平台", { run, platform: "win32", now: () => 1000 });
  assert.deepEqual(second, first);
  assert.equal(calls, 1, "the icon position is cached for the short desktop-layout window");
  const missing = await desktopIcon("不存在", { run: (_c, _a, _o, done) => done(null, "", ""), platform: "win32", now: () => 0 });
  assert.equal(missing, null);
  assert.equal(await desktopIcon("微信", { run, platform: "darwin" }), null);
});
