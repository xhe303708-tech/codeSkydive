# Prompt 快照 03：版本一致性、离线更新与入口清理

**日期：** 2026-12-27  
**AI 工具：** DeepSeek Harness（DSH）  
**对应报告：** `03-ai-collaboration-report.md` 第 2.3 节 C  
**性质：** 用户 Prompt + 实现与当前验证

> 第 1 节为用户 Prompt（由用户原始口述整理）；逐字原始口述保存在文末附录。

## 1. 用户 Prompt

### 1.1 版本与检查更新

> 请把用户可见的版本统一显示为“比赛测试版本 0.01”。点击“检查更新”时直接显示这个比赛测试版本信息，不要出现更新失败或网络错误。内部版本号继续保留数值 semver，设置、托盘、更新弹窗等用户可见入口保持一致。

### 1.2 删除“新功能”

用户发来 Windows“新功能”窗口/托盘项截图后说：

> 请把这个 Windows 端的“新功能 / What's New”功能彻底删除：包括这个窗口、托盘入口、协议入口、启动时的弹出分支、相关偏好配置、三语文案、打包内容及残留文件。不要只隐藏按钮；macOS 的发布说明功能保留，不要误删。

## 2. 实现

### 2.1 版本标签

- 内部 semver：`0.0.1`；
- 用户可见标签：`比赛测试版本 0.01`；
- 设置、托盘、服务 `/health` 与弹窗保持一致；
- 相关文件：`package.json`、`src/version.js`、`app-win/.../Shell/UpdateCheck*.cs`、三语资源；
- 回归：`test/win-competition-version.test.js`。

### 2.2 检查更新

- 比赛测试版本直接显示当前版本，不请求更新 feed，不因无网络显示错误；
- User-Agent 使用数值版本；
- 弹窗使用最前显示策略，修复被 topmost 设置窗口遮挡的问题；
- 当前截图：`assets/settings-update-current.png`。

### 2.3 删除 Windows“新功能”

- 删除 Windows 的 What's New 窗口、数据类、托盘入口、协议入口、启动分支、偏好字段、三语资源、打包 feed 与安装/构建目录中的 `WhatsNew`；
- 保留 macOS 的发布说明路径，避免跨平台误删；
- 回归：`test/win-whats-new-removed.test.js`、`test/win-tray-menu.test.js`、`test/win-launch-intro.test.js`。

## 3. 当前验证

- Node 全量测试：**1343 项，1336 通过，7 跳过，0 失败**；
- WinUI Release 构建：**0 错误**；
- 版本字段：`version=0.0.1`、`versionLabel=比赛测试版本 0.01`；
- 当前设置/更新弹窗截图见 `assets/settings-update-current.png`。

## 4. 人工引导与结论

AI 从“界面调用了 MessageBox”继续验证真实可见性，修复了弹窗被 topmost 设置窗口遮挡的问题；对“新功能”也从入口追到启动、资源和打包链路，而不是只隐藏一个按钮。用户以真实窗口验收，AI 以回归测试与构建收尾。

## 附录：用户原始消息（未改写，证据留存）

以下为用户原始口述，保留口语、错别字与标点，用于核对整理稿未改变核心诉求。

> 点击检查更新就显示 比赛测试版本 把版本都改为比赛测试0.01版本

> 这个删了
