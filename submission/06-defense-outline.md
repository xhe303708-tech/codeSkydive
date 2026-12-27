# 1　答辩定位

**建议时长：** 9–10 分钟（15 页）  
**配套文件：** `codeSkydive-defense.pptx`（15 页，含逐页讲稿备注）/ `codeSkydive-defense.pdf`（15 页）  
**主线：** 整体软件（macOS + Windows，共享 Node.js 服务与协议）；现场构建与新增功能验证在 Windows 11 x64，macOS 作为已有平台与“公开基准”出现。  
**国赛评分对齐：** 过程可复现性 25%、解题有效性与实用价值 25%、方法创新与意图控制 20%、工程质量与架构 15%、用户体验与产品精细度 15%。

一句话主张：**codeSkydive 不替代模型；它让任何 MCP Agent 的电脑操作变得可验证、可并发、可解释。**

# 2　逐页结构

## 第 1 页｜封面

codeSkydive；面向任意 AI Agent 的本地电脑操作执行层；Windows 11 · 0.0.1 · 2026-12-27；赛道与作品版本。公开材料不展示个人身份信息、账号或私人路径。当前答辩 PPT/PDF 仍是既有生成稿，需按最新答辩提纲重做或复核。

## 第 2 页｜问题：动作级模型循环

展示“截图 → 思考 → 点击 → 再截图”。三个后果：模型往返随步数增长；执行细节（焦点、遮挡、权限、输入路由）被交给模型；模型自述不能证明任务完成。引用 macOS 公开基准：3 vs 7 个模型轮次、19.6 s vs 22.9 s、$0.17 vs $0.43，并在页脚标注“macOS 公开基准，不是 Windows 性能”。

## 第 3 页｜系统架构

架构图：接入（任意 MCP Agent、内置 Agent、语音）→ 共享 Node.js 服务（协议、计划、调度、等待、验证）→ 平台执行层（macOS 原生执行器 / Windows Rust helper：UIA/MSAA/Win32、截图、输入路由）→ 系统目标（桌面、应用、任务栏）→ 桌面界面（macOS app / WinUI 3 HUD、DSH CUA）。强调整体软件架构与本次 Windows 11 构建、测试和本机观测的分工。

## 第 4 页｜对比与定位：从动作级工具，到意图级执行层

只讲机制，不讲“全面领先”。对比五条：调用粒度、结果语义、状态与并发、Windows 执行、反馈。每个对比项都配证据（测试文件或公开基准）。最后一句话：**不是替代模型，而是让任何 MCP Agent 的操作可验证、可并发、可解释。** 本页的作用是让评委在 30 秒内明白这不是套壳 MCP。

## 第 5 页｜意图级协议

MCP 核心面只有 `observe` 与 `act`。`observe`：UIA/AX 树、元素索引、窗口/frame、截图、OCR、`capture_id`，不移动焦点与指针。`act`：一次执行整段计划，步骤包含 click、type、key、scroll、drag、locate_click、wait，可带 `until` 与 `capture_id`。**`wait` 是 act 的步骤/条件，`reset` 是请求结束时由调度与执行层执行的收尾，不是 MCP 工具。** 另有 `list_apps`、`search_actions`、`get_action_guide`、`execute_action` 等发现工具。

## 第 6 页｜可验证执行与失败恢复

ActionResult 五态：`confirmed`、`partial`、`unverifiable`、`suspected_noop`、`refused`；每步带 `route`、`evidence`、`hint`，计划级结果按固定优先级汇总。验证信号：UIA/AX 文本与焦点状态、亮度签名/像素变化（2% 阈值）、目标消失、条件等待；缺失基线不能算 `changed`。等待条件：`ax_contains`、`ax_absent`、`screen_changed`、`vision`，视觉判断使用剩余超时作为真实 deadline。**现场演示：正常计划 → 触发 suspected_noop / user-busy / stale → 重新 observe → 恢复。**

## 第 7 页｜Windows 原生执行

Rust helper 通过命名管道与 Node 通信；目标解析优先级：步骤 HWND/frame → 缓存 frame/应用名 → 屏幕点窗口；排除自身窗口、透明/工具窗与不可见窗口。桌面 `Progman`/`WorkerW`、应用 HWND、任务栏 `Shell_TrayWnd` 三类目标。任务栏左键走真实 shell click，不依赖只改选择态的 UIA Invoke。输入路由：后台、非高风险 Chromium/Electron 的短时前台、显式系统输入、任务栏 shell click；用户活跃或游戏前台时 `user-busy`，高危目标、UIPI 与高完整性窗口拒绝。

## 第 8 页｜统一 CUA 反馈

DSH 同源动画器（MIT）独立进程绘制指针、按压/波纹、拖拽、目标边框与提示条。步骤带 `window`/`window_frame`，`CuaTargetResolver` 绑定目标窗口；桌面全屏框、应用窗口框、任务栏框复用同一动画器。任务栏 48 px → 最小高度补丁 80→40（宽度仍 80）。**反馈不阻塞执行：** 点指令写入后立即回报可执行，真实输入随即派发；动效缩短以贴近真实动作。内置 planner 在 HUD 光标监听可用时传递 `cursor_id`，无监听立即返回。正确性由本地回读保证，动画不是成功证明。

## 第 9 页｜当前 Windows 产品

WinUI 3：启动页 → HUD → 命令栏 → 结果卡（原始指令、状态、答案、失败原因）→ 托盘与设置。结果卡展示真实服务状态；启动约 0.686 s 出现、约 2.4 s 移交 HUD；纯打开记事本 0 模型轮次、0 tool calls、5 ms。快速路径只处理明确目标，复杂句交给 planner。

## 第 10 页｜Windows 当前验证

Node 1343 项（1336 通过、7 跳过、0 失败）；TypeScript 通过；Rust 105 通过；WinUI Release 0 错误、42 个既有分析器警告。关键回归：`action-result`、`verify`、`cua-objects`、`lanes`、`step-resolution`、`win-taskbar`、`cua-animator-ui`、`win-launch-intro`、`voice-loop-*`。本机运行观测：桌面 `Progman 1920×1080`、计算器 `198,359,322,534`、任务栏 `0,1032,1920,48`。Windows 尚无长任务基准，不报告 Windows 任务成功率。

## 第 11 页｜macOS 公开基准（仅作对照）

Mac 10 项日常任务：codeSkydive 10/10、中位 5.3 s；Skydive 9/10、10.2 s；Freefall 4/10、14.7 s。同任务分步 computer use：3 vs 7 轮、19.6 vs 22.9 s、$0.17 vs $0.43。四模型 × 三工具 108 次运行全部通过，中位 12.2 s / 21,857 tokens；agent-desktop 18.9 s / 73,378；Cua Driver 38.8 s / 228,887。本地 grounding 20/20，流式 557 ms / 非流式 692 ms。页脚固定“macOS 公开基准，不与 Windows 合并”。

## 第 12 页｜AI 协同：人机分工与三个迭代

人：目标、真实环境、验收、否决与最终提交；AI：读 trace/源码、提出假设、修改、补测试、构建与记录。迭代 A：应用内光标与任务栏 → 发现元素中心丢失 window/frame、任务栏需真实 shell click、统一 DSH 动画器、80→40 补丁；回归 step-resolution、win-taskbar、cua-animator-ui。迭代 B：用户否决“AI 味”启动页 → Material 3 原则、减弱动效、HUD 交接；回归 win-launch-intro。迭代 C：版本标签统一、离线更新提示、置顶修复、“新功能”从入口清到资源与打包；回归 win-competition-version、win-whats-new-removed、win-tray-menu。`prompts/01`–`04` 第 1 节保存整理后的用户 Prompt，文末附录逐字保留原始口述，`evidence/` 为脱敏会话；人每次用真实 Windows 窗口验收，AI 不以自述代替测试。

## 第 13 页｜工程与可复现

命令链：`npm ci` → Rust release 构建 → `.\app-win\build.ps1` → 启动 → `/health` / `doctor` → 计算器与任务栏验证 → Node/TS/Rust 回归。证据入口：`prompts/00`–`04`、`evidence/`、`docs/research/`、`04-10-minute-reproduction.md`。2026-12-27 已完成提交前审计与验证：临时/私有文件已排除、内部文档路径脱敏、站点旧 logo 已替换、未发现真实密钥、四项验证通过；`design/icon/` 中 macOS 旧橙色图标仍是独立遗留项，不在 Windows 比赛包内。下一阶段把桌面冒烟纳入 CI，并补 Windows 长任务评测。

## 第 14 页｜边界、取舍与路线

边界：Windows preview；Chromium/Electron 在缺少 CDP 时可能需要短时前台；UIPI、高完整性窗口、部分 UWP/XAML 受限；用户活跃/游戏前台会延迟或拒绝；远程模型 first-token 可能主导体感；Windows 长任务基准未完成。取舍：后台优先换低打扰；反馈不阻塞换低延迟；本地回读换可验证，代价是无回读动作只能标 `unverifiable`；结构化失败换不重复输入，代价是调用方需处理五态。路线：Windows 长任务评测、CI 桌面冒烟、UIA/后台输入覆盖、local-first 与隐私证据、版本化发布。

## 第 15 页｜结论与问答

三句话：意图级 MCP 减少模型轮次；五态 ActionResult 与快照/所有权让成功可区分、并发安全；Rust helper + HUD + DSH CUA 把 Windows 执行与反馈统一起来。Windows 数据与 macOS 公开基准严格分开。当前材料是提交准备包；公开仓库、演示视频与门户提交由参赛者本人在提交前完成，未完成前不声称已提交。结束语：**让 Agent 操作电脑，成为可验证的系统能力。**

# 3　现场演示保底

1. 启动当前 Windows 构建，展示启动页 → HUD。
2. `/health` 与 `doctor` 输出。
3. 计算器内点击 9；展示结果卡与 DSH 目标框。
4. 任务栏图标点击；展示任务栏目标框。
5. 纯打开记事本；展示本地快速路径与 0 模型轮次。
6. **失败恢复：** 用旧 `capture_id` 触发 stale 拒绝；让目标被遮挡触发 `suspected_noop`；重新 observe 后成功。若实时条件不稳定，展示真实日志/测试文件，不伪造。

现场失败时展示真实错误、`effect` 与 trace，不反复盲试，不口头改成“应该成功”。

# 4　问答准备

**问：最大的创新点是什么？**  
答：不是“又包了一层 MCP”，而是把意图级调用、五态结果、快照/所有权与 Windows 目标模型连成闭环。`act` 一次执行整段计划；每步有本地证据和结构化失败；`capture_id` 与 owner 防止旧索引；桌面、应用、任务栏共享输入策略与 CUA 反馈。单独看每个点都有工程先例，组合起来才是这套系统可验证、可并发、可跨 Agent 使用的原因。

**问：和官方 Computer Use 或其它 MCP computer-use 的区别？**  
答：本项目的定位是执行层，不是模型。任何 MCP Agent 都能接入；服务端做计划执行、等待、验证和状态管理；结果不是布尔值而是五态；Windows 侧有真实的 UIA/MSAA/Win32/任务栏目标模型和输入安全边界。macOS 公开基准只说明方法量级，Windows 当前证据是构建、回归与本机观测。

**问：模型轮次怎么证明减少了？**  
答：macOS 公开同任务对照为 3 vs 7 轮；Windows 纯打开应用的快速路径实测 0 模型轮次、0 tool calls、5 ms。Windows 还没有长任务基准，所以我们不报告 Windows 任务成功率；平台不同，两组数据分开写。

**问：为什么不让模型自己确认成功？**  
答：模型自述没有执行证据。我们用 UIA/AX 读回、焦点状态、亮度签名/像素变化、目标消失与条件等待；没有可靠证据的动作返回 `unverifiable`，看起来成功但未变化返回 `suspected_noop`。这样调用方不会把“已点击”当成“已完成”。

**问：任务栏为什么要用真实 shell click？**  
答：实测该场景下 UIA Invoke 只改变按钮选择态，不会激活应用；所以主任务栏左键强制走 shell 的点击处理器。任务栏是系统表面，按 `Shell_TrayWnd` 解析，而不是普通应用；点击后不恢复旧的持久前台会话，否则用户刚激活的窗口会被切走。

**问：CUA 动画会不会拖慢执行？**  
答：不会成为执行前置条件。DSH 动画器在点指令写入后立即回报可执行，真实输入随即派发；动画在分发点自行收尾并维持指针/边框。动效还缩短了头部移动和点击后延迟。内置 planner 在 HUD 监听存在时可以等待 `cursor_id` 回执，没有监听时立即返回；MCP `act` 的 step 事件不阻塞输入。正确性不依赖动画。

**问：多个 Agent 并发时怎么防止 stale click？**  
答：观察生成带版本的快照与 `capture_id`；元素句柄只能用于同一窗口的当前快照；`act` 带旧 `capture_id` 会快速失败。调度器按应用进程建泳道，记录 owner；带索引的请求发现 owner 已变会要求重新观察。每轮结束在该应用泳道 `reset`，按应用收尾。相关测试是 `cua-objects`、`lanes`、`click-native-binding`。

**问：安全与隐私怎么保证？**  
答：执行层：高危目标拒绝；UIPI/完整性检查；用户活跃与游戏前台返回 `user-busy`；输入策略默认 `auto + ask`；`background` 模式绝不物理/前台输入。隐私层：密码字段、密码管理器、登录/凭据窗口触发 fail-closed，云端请求被拒绝；屏幕文本转义为不可信内容；DCC 支持 local-only。需要说明的是，这不是沙箱，无法消除所有界面变化和模型判断风险，所以我们把可解释失败作为产品的一部分。

**问：AI 的贡献和原创边界？**  
答：仓库包含已有 codeSkydive 基础、MIT 的 DSH CUA 动画器与若干依赖；不是从零生成，也不把它们写成原创。人的贡献是目标、真实场景、验收、否决和最终提交；AI 的贡献是 trace/源码诊断、实现、补测试、构建与记录。证据在 `prompts/00`–`04`、`evidence/` 与对应测试；AI 不被描述为独立作者。

**问：国赛要求完整 Prompt 链，你们怎么证明？**  
答：`prompts/00` 串联 A/B/C 三条链的 AI 可见回复与人工纠偏；`prompts/01`–`04` 第 1 节保存整理后的用户 Prompt，文末附录逐字保留原始口述；`evidence/` 是上一轮 DSH 会话的脱敏导出（含时间、序号、用户消息与可见 AI 回复），并附 manifest 与校验信息。报告第 2 章把核心迭代写成“用户 Prompt → AI 建议/修改 → 人工纠偏 → 测试/构建”的链。整理稿与原始口述明确分开，不把改写文字冒充历史原话。

**问：为什么没有 Windows 长任务基准？**  
答：当前 Windows 证据是构建、回归与本机运行观测；长任务评测需要统一任务集、独立判定与多轮运行，工作量还未完成。我们不把 macOS 公开基准当作 Windows 结果，也不把 1343 项自动化测试当作任务成功率。下一阶段会公开 Windows 任务定义、判定脚本与结果。

**问：现有材料算已经提交吗？**  
答：不算。当前是提交准备包；公开仓库推送、演示视频录制与门户上传需要参赛者本人完成。国赛硬性要求中的 5–8 分钟视频（至少 2 分钟 AI 协同）、公开仓库与细粒度 commit、至少 3 条核心 Prompt 链缺一不可；材料中的证据与命令可以交叉核对，但不替代实际提交。

# 5　答辩前检查

核对封面与门户中的姓名、学校、组别、指导教师；公开仓库、技术文档、Prompt 与视频能从无登录浏览器打开；Windows 与 macOS 数据标注清楚；测试数字与最终构建一致；不把 macOS 结果写成 Windows 结论；不把 `wait`/`reset` 说成 MCP 工具；不把 CUA 动画说成输入的前置条件。国赛提交前逐条对照官方页面：公开仓库 + 细粒度 Git 历史 + ≥3 条完整 Prompt 链 + README 10 分钟复现 + 5–8 分钟 1080p 视频（≥2 分钟 AI 协同）+ ≤30 页技术文档。
