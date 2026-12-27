import { test } from "node:test";
import assert from "node:assert/strict";
import { systemPromptFor, unrequestedApp } from "../src/agent/tools.js";

test("a desktop shortcut click never authorizes Task Manager or Explorer as a search step", () => {
  const desktopClick = [{ role: "user", content: "点击我桌面上的完美世界竞技平台" }];
  for (const app of ["Taskmgr", "task manager", "explorer", "explorer.exe", "Program Manager"]) {
    assert.match(unrequestedApp(app, desktopClick), /not requested/, app);
  }
  assert.equal(unrequestedApp("Notepad", desktopClick), null);
  assert.equal(unrequestedApp("Taskmgr", [{ role: "user", content: "打开任务管理器" }]), null);
  assert.equal(unrequestedApp("explorer", [{ role: "user", content: "打开下载文件夹" }]), null);
  assert.match(systemPromptFor("win32"), /never open Task Manager, File Explorer, Program Manager/);
  assert.match(systemPromptFor("darwin"), /never open Task Manager, File Explorer, Program Manager/);
});
