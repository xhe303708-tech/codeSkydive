# Prompt 快照 02：启动页：从“AI 味”到克制的动效

**日期：** 2026-12-27  
**AI 工具：** DeepSeek Harness（DSH）  
**对应报告：** `03-ai-collaboration-report.md` 第 2.2 节 B  
**性质：** 用户 Prompt + 最终实现与当前验证

> 第 1 节为用户 Prompt（由用户原始口述整理）；逐字原始口述保存在文末附录。

## 1. 用户 Prompt

> 当前启动动画不够好看。我需要更有质感、更高级的设计，启动时应该有明显的跑马灯式动效，让用户一眼就能看出应用正在启动。

> 开场动画的 AI 味太重，整体观感不够高级。请参考 Google 的前端设计规范重新设计，采用克制、现代的视觉与动效，不要靠堆叠光效来制造效果；同时确保开场结束后能顺利进入可用的 HUD。

## 2. 最终方向与实现

- 参考 Material 3 Expressive 的 loading indicator 与 motion 原则；
- 浅色表面、克制色阶、大圆角与清晰节奏；不使用高密度霓虹灯珠；
- 使用当前蓝紫花形 codeSkydive 标识；五颗胶囊节奏波、版本与标题；
- 入场后短停顿，再淡出并移交 HUD；
- 支持减弱动效；`--background` 启动不显示开场。

当前文件：

- `app-win/src/codeSkydive.Win/Shell/LaunchIntroWindow.cs`
- `app-win/src/codeSkydive.Win/Shell/LaunchIntroWindow.Art.cs`
- `app-win/src/codeSkydive.Win/Shell/LaunchIntroWindow.Motion.cs`
- `app-win/src/codeSkydive.Win/Shell/ShellApp.cs` 启动分支
- `app-win/.../Strings/{en-US,zh-Hans,zh-Hant}/Resources.resw`
- 回归：`test/win-launch-intro.test.js`

## 3. 当前验证

- 当前启动截图：`assets/launch-current.png`；
- 启动页显示当前品牌标识、`比赛测试版本 0.01` 与三语文案；
- 回归覆盖：快捷方式启动播放开场、后台启动不弹开场、卡片结构、五颗胶囊节奏波、入场缩放/透明度与 HUD 交接；
- Node 全量测试：**1343 项，1336 通过，7 跳过，0 失败**；
- WinUI Release 构建：**0 错误**。

## 4. 人工引导与结论

用户关注的是“高级、克制、不要 AI 味”，而不是更多光效。最终实现以排版、色阶、节奏与留白为主，并用当前真实截图、测试与构建验证。AI 负责把方向落成代码与动效，不替代人的审美判断与验收。

## 附录：用户原始消息（未改写，证据留存）

以下为用户原始口述，保留口语、错别字与标点，用于核对整理稿未改变核心诉求。

> 这个太难看 我需要高级的设计 跑马灯一样启动 明白吗

> 开场动画太难看 了ai味道很严重 我需要你去看看谷歌的前端设计 来重新设计这些东西
