**作品名称：** codeSkydive —— 面向任意 AI Agent 的本地电脑操作执行层与统一可视化反馈

**参赛赛道：** 第九届传智杯 · AI 创新应用挑战赛（个人赛 / Vibe Coding）

**参赛组别：** C 组（高职高专院校）

**作品版本：** 比赛测试版本 0.01（内部版本 0.0.1）

**公开仓库：** <https://github.com/xhe303708-tech/codeSkydive>

**提交日期：** 2026-12-27

# 作品速览

| 项目 | 内容 |
|---|---|
| 一句话定位 | 让任意 AI Agent 在本机把“想做什么”可靠地执行成“做成了什么” |
| 作品形态 | Windows 11 / macOS 跨平台桌面软件 + 本地执行服务 |
| 核心技术 | 意图级 MCP、五态 ActionResult、Windows 原生执行、统一 CUA 反馈、local-first grounding |
| 当前验证（Windows 11 x64） | Node 1343 项测试（1336 通过、7 跳过、0 失败）；Rust 105 项通过；TypeScript 通过；WinUI Release 0 错误 |
| 配套材料 | 公开仓库、完整提交历史、3 条完整 Prompt 链、脱敏会话证据、演示视频、10 分钟复现指南 |

# 一、项目详情与使用方式

## 1.1 项目是做什么的

codeSkydive 是面向任意 AI Agent 的本地电脑操作执行层。Agent 负责理解目标、提交意图或步骤计划；codeSkydive 在本机完成目标解析、计划执行、等待、回读验证与可视化反馈，把电脑操作从“模型不断截图、点击、再截图”改造成一套可验证、可解释、可复用的系统能力。

过去一年，computer-use agent 的能力提升很快，但真正落地到日常电脑时，问题通常不在“模型会不会点”，而在“点了到底有没有用”。动作级方案每一步都要回到模型：截图、思考、点击、再截图，任务越长，模型往返越多，延迟和上下文噪声越大；桌面、应用窗口、任务栏是不同目标，UIA、MSAA、Win32、Chromium 和 XAML 需要不同的输入路径；密码框、高完整性窗口、用户正在操作电脑等场景，模型也很难仅凭截图作出可靠判断。更关键的是，“动作已送达”经常被当成“任务已完成”。

codeSkydive 把这一层从模型端收回到本机：接口层只保留 `observe` 与 `act` 两个核心工具，`observe` 读取无障碍树、元素索引、窗口与 frame、可选截图和 OCR 文本，`act` 一次接收整段步骤计划；服务端在本地完成目标解析、输入路由、条件等待、回读验证和结果汇总。每个动作统一返回五态 `ActionResult`：`confirmed`、`partial`、`unverifiable`、`suspected_noop`、`refused`，调用方看到的不再是一个模糊的“成功”，而是“执行了且证明了”“执行了但没证明”“看似执行但没有效果”或“被安全策略拒绝”。

codeSkydive 覆盖 **macOS 与 Windows**：两端共享 Node.js 服务、意图级协议、结果契约与调度/验证逻辑；macOS 端保留已有平台能力，Windows 端提供本次新增的 Rust helper、WinUI 3 产品界面和统一 CUA 反馈。本次提交的构建、回归与真实桌面观测在 Windows 11 x64 完成，量化数据均来自当前 Windows 构建。

## 1.2 使用方式

codeSkydive 的使用路径很短：打开桌面应用，用一句话说出或输入目标，剩下的事情交给本地执行层；无论用户使用的是内置语音 Agent，还是外部 MCP Agent，最终都走同一套 `observe` / `act` / `reset` 协议。

1. **获取与启动。** 从公开仓库 <https://github.com/xhe303708-tech/codeSkydive> 获取源码。准备 Node.js 20+、.NET 10、Windows App SDK 与 Rust 工具链，执行 `npm install`；Windows 端通过 `powershell -ExecutionPolicy Bypass -File .\app-win\build.ps1` 构建 WinUI 3 应用，启动后服务监听 `http://127.0.0.1:18790/mcp`，也支持 `node bin/codeskydive.js mcp` 的 stdio 接入。完整步骤见提交材料中的《10 分钟复现与验证指南》。
2. **下达目标。** 在命令栏按 `Ctrl+Alt+Space` 唤起，直接说话或打字。例如“打开记事本”“在计算器中点击 9”“点击任务栏的计算器图标”。纯打开应用的命令会走本地快速路径，其余任务交给 Agent 规划成步骤计划。
3. **观察执行与结果。** 屏幕上会显示虚拟指针、按压波纹、目标窗口边框与提示条；结果卡保留用户原始指令，显示运行状态、答案或失败原因。每一步都有结构化结果，失败时能区分需要前台、权限不足、目标过期、用户正在占用或高风险目标被拒绝。
4. **请求收尾。** 每轮任务结束调用 `reset`，清理焦点会话、按键状态、临时覆盖与事件绑定，避免状态泄漏到下一次任务。

一句话概括整个链路：**说一句目标 → Agent 通过 `observe` / `act` 调用 → 本地执行与验证 → 结果与反馈可见 → `reset` 收尾。**

# 二、项目亮点

codeSkydive 的亮点不是功能堆叠，而是把“Agent 操作电脑”做成一套可验证的系统能力：接口是意图级的，结果是可以读回验证的，执行下沉到本机，反馈是统一且不阻塞的。

## 2.1 意图级 MCP：一次调用执行整段计划

常见 computer-use 封装把每个动作暴露成一个工具调用，模型每一步都要重新进入循环。codeSkydive 的 `act` 接收步骤数组，在一次调用中完成多步执行，并返回每步结果、逐步耗时、计划级结果、执行后的无障碍树与失败截图。`wait` 是步骤和条件，用来表达“等窗口出现”“等文本出现”“等画面变化”，`reset` 负责请求收尾，它们都不是额外的 MCP 工具。模型轮次因此减少，元素索引、等待、遮挡检查、输入路由与失败恢复则留在本地，不占用模型上下文。

## 2.2 可验证执行：把“成功”拆成五种状态

codeSkydive 不用单一布尔值表示动作结果。`confirmed` 必须来自本地读回、快照变化或条件满足；`unverifiable` 表示动作已送达但没有可靠回读证据；`suspected_noop` 表示看似执行却没有产生预期效果；`refused` 表示权限、策略或目标条件不允许执行。配合快照、所有者与 `capture_id` 约束，新的观察会使旧元素句柄失效，另一个 Agent 改过同一应用后旧索引会被拒绝。它解决的是并发与长任务里最常见的“拿着旧坐标乱点”。

## 2.3 Windows 原生执行：桌面、应用、任务栏都按真实目标处理

Windows 端的执行器是独立 Rust helper，覆盖 UIA、MSAA、Win32 窗口与消息、截图、OCR、窗口枚举、焦点、光标与输入路由。桌面返回 `Progman` / `WorkerW` 全屏框，应用返回目标 HWND 的窗口框，任务栏返回 `Shell_TrayWnd` / `Shell_SecondaryTrayWnd` 框；任务栏左键走真实 shell click，因为 UIA Invoke 在该场景只改变选择态，不会激活目标应用。输入默认后台优先，必要时才申请前台；用户正在操作电脑时返回 `user-busy`，终端、密码管理器、同意界面与远程界面等高危目标始终拒绝，UIPI 失败会给出明确原因。

## 2.4 统一 CUA 反馈：操作看得见，但不拖慢输入

桌面、应用与任务栏共用一套 DSH CUA 动画器，统一绘制虚拟指针、按压/波纹、拖拽连线、目标窗口边框与提示条，而不是三套 UI。动画器在点指令写入后立即回报可执行状态，真实输入照常派发，不等待动画完成；针对 Windows 11 主任务栏 48 px 的高度，补丁把最小反馈高度从 80 px 降到 40 px，并修复了录屏中动画不可见的问题。用户能看见 Agent 在做什么，正确性仍然由本地回读保证。

## 2.5 本地优先、隐私守卫与快速路径

定位与验证按“本地元素/文本/规则优先，本地视觉模型其次，云端视觉模型最后”的顺序级联。隐私守卫采用 fail-closed 策略：焦点位于密码字段、前台是密码管理器/凭据代理或窗口标题是登录/凭据提示时，直接拒绝云端请求；屏幕文本进入本地模型 Prompt 前会转义并标记为不可信内容。Device-Cloud Collaboration 支持 `dcc-hybrid`、`cloud-plan-local-perceive` 与 `local-only` 三种模式。对意图明确的命令，本地快速路径可以直接完成：Windows 当前观测中，纯打开记事本以 0 模型轮次、0 tool calls、5 ms 收尾。

## 2.6 工程化与可复现

项目不是只有演示画面：Windows 当前构建通过 Node 全量 1343 项测试（1336 通过、7 跳过、0 失败）、Rust helper 105 项测试、TypeScript 类型检查与 WinUI Release 构建（0 错误，42 个既有分析器警告）。启动开场约 0.686 s 出现、约 2.4 s 移交 HUD；桌面、计算器与任务栏目标框均可解析。仓库提供 10 分钟复现指南、3 条完整 Prompt 链、脱敏会话证据与演示视频，评审可以在本机重新跑通。

# 三、AI 技术落地与测试使用情况

项目的 AI 技术落地分为两条线：一是产品自身的 AI 能力（语音输入、Agent 意图理解、local-first grounding 与隐私守卫），二是研发过程中的 AI 测试技术落地（用 DSH 辅助诊断、实现、补测试与回归验证）。两条线最终都以可运行的 Windows 构建、自动化测试与真机观测验收。

## 3.1 产品中的 AI 能力落地

codeSkydive 本身就是一个 AI 落地产品：语音或文字输入经过 Agent 的意图理解与计划，再交给本地执行层；语音识别与语音播报支持本地引擎和在线引擎切换，桌面设置页可以管理模型、语音、服务与权限。AI 不直接“猜坐标”，而是通过 `observe` 读取结构化界面状态，再通过 `act` 提交计划；执行结果由本地回读验证，模型只负责理解与决策，不承担它并不擅长的桌面状态管理。外部任意 MCP Agent 也可以接入同一服务，项目不绑定某一家的模型或客户端。

## 3.2 AI 协同研发与过程证据

项目开发使用 DeepSeek Harness（DSH）作为 AI 编码工具：本人负责目标、产品方向、真实场景、验收与否决，AI 在明确约束下承担 trace/源码诊断、代码实现、补测试、构建与文档整理。为了保留过程，提交材料给出了 3 条完整 Prompt 链（A 光标与任务栏、B 启动开场、C 版本与入口清理）、4 份迭代快照、38 条脱敏会话消息与 5 张原始截图；每条结论都能对应到代码、测试或会话记录。AI 的产出经测试、构建和真机验收后才进入最终版本。

## 3.3 测试与验证结果

| 验证项 | 运行对象 / 命令 | 当前结果 |
|---|---|---|
| Node 全量测试 | `node test/run.js` | 1343 项，1336 通过，7 跳过，0 失败 |
| TypeScript | `npm run typecheck` | 通过 |
| Rust helper | `cargo test --manifest-path native-win/Cargo.toml` | 105 通过，0 失败 |
| WinUI Release | `.\app-win\build.ps1` | 0 错误，42 个既有分析器警告 |

Windows 真机运行观测：启动开场约 0.686 s 出现、约 2.4 s 移交 HUD；纯打开记事本 0 模型轮次、0 tool calls、5 ms 收尾；桌面目标框为 `Progman 0,0,1920,1080`，计算器应用目标框为 `198,359,322,534`，任务栏目标框为 `Shell_TrayWnd 0,1032,1920,48`。回归测试覆盖 `action-result`、`verify`、`cua-objects`、`lanes`、`step-resolution`、`win-taskbar`、`cua-animator-ui` 等关键契约；提交前扫描未发现真实 API Key、私钥或私人路径。项目还将本地语音、模型调用、隐私守卫、目标解析、输入路由和 CUA 反馈放在同一套可复现构建中，AI 能力的落地效果以测试输出和真实桌面观测为准。

# 四、项目涉及的关键技术

| 层次 | 关键技术 | 在本项目中的作用 |
|---|---|---|
| 接入协议 | MCP（Streamable HTTP / stdio）、JSON-RPC | 任意 MCP Agent、内置 Agent 与语音共用同一执行入口 |
| 服务端 | Node.js（ESM）、意图级 `observe`/`act`、`wait`、`reset` | 计划执行、条件等待、结果汇总与请求收尾 |
| 结果契约 | 五态 `ActionResult`、快照/所有权、`capture_id`、应用泳道 | 区分成功、部分成功、不可验证、无效果与拒绝；保障并发安全 |
| Windows 执行器 | Rust、`windows` crate、UIA/MSAA/Win32、命名管道 | 目标解析、输入路由、截图/OCR、任务栏 shell click 与安全边界 |
| 桌面界面 | WinUI 3、.NET 10、Windows App SDK、XAML | 命令栏、结果卡、托盘、设置、启动页与三语文案 |
| CUA 反馈 | DSH CUA 动画器（MIT，随仓库内置并本地打补丁） | 虚拟指针、按压/波纹、窗口边框与提示条，统一桌面、应用、任务栏 |
| 本地 AI | local-first grounding、语音识别/播报、级联视觉、隐私守卫 | 本地优先的定位、可离线路径与敏感场景 fail-closed |
| 跨平台 | macOS 原生应用 + 共享 Node.js 服务与协议 | 同一协议、结果契约与验证逻辑覆盖 macOS 与 Windows |
| 工程验证 | Node 测试、Rust `cargo test`、TypeScript、WinUI Release 构建 | 让功能、协议、界面与反馈都能重复验证 |

整体架构可以概括为：**接入层（任意 MCP Agent、内置 Agent、语音）→ 服务层（计划、调度、等待、验证）→ 执行层（Rust helper：UIA/MSAA/Win32）→ 系统目标（桌面、应用、任务栏）→ 界面层（WinUI 3 HUD、结果卡、DSH CUA 反馈）**。一次请求从 `observe` 开始，经 `act` 在对应应用泳道中执行，每一步产生结构化结果，最后由 `reset` 收尾。

# 五、项目相关图片

![图 1　codeSkydive 分层架构：接入层、Node.js 服务、Rust helper、系统目标与 WinUI 3 界面](assets/architecture.png "w=16cm")

![图 2　启动页：比赛测试版本 0.01 与品牌标识；Windows 当前观测约 0.686 s 出现、约 2.4 s 移交 HUD](assets/launch-current.png "w=9cm")

![图 3　语音设置：本地与在线语音识别引擎可切换，界面为当前 Windows 版本](assets/settings-voice-current.png "w=13cm")

![图 4　设置页：版本信息、检查更新入口与命令栏等偏好配置](assets/settings-update-current.png "w=11.5cm")

![图 5　系统托盘菜单：打开命令栏、停止当前任务、运行环境、设置与检查更新](assets/tray-current.png "w=6.5cm")

更多真实操作过程（包括浏览器操作、桌面与任务栏点击、版本提示和 AI 协同过程）见提交材料中的演示视频 `codeSkydive_演示视频.mp4`。

# 六、发表与获奖情况

截至 2026-12-27，本项目为首次参赛作品，此前未以本项目名义公开发表论文、参加其他赛事或获得奖项。项目代码已于 2026-12-27 在 GitHub 开源公开，仓库地址为 <https://github.com/xhe303708-tech/codeSkydive>，包含完整提交历史、测试、Prompt 链、脱敏会话证据与复现文档。

# 七、与其它项目的关系及原创说明

codeSkydive 由本人自主立项、设计并主导开发，不是在其它商业或开源项目上做二次优化。项目选题、产品定位、意图级 MCP 协议、五态 `ActionResult` 与快照/所有权机制、Windows 原生执行链路、Node、Rust 与 WinUI 3 的分层架构，以及桌面、应用与任务栏的统一反馈方案，均由本人围绕真实桌面自动化需求完成方案取舍和持续迭代。

在技术方案上，项目参考了 CUA（Computer Use Agent）的意图级电脑操作思路、CUA Driver 的输入路径思路、DeepSeek DSH CUA 动画器的交互反馈实现，以及 Win32、UIA、MSAA 等 Windows 原生能力。其中，DSH CUA 动画器按 MIT 许可证引入，上游许可证与本地修改记录保存在 `vendor/cua-animator/`；WinUI.LiquidGlass 等第三方依赖按其原许可证使用。在参考方案与上游组件之上，本项目完成了面向 Windows 和跨平台场景的架构设计、协议约束、验证机制与工程集成。所有参考与许可证信息均在 `NOTICE.md`、`LICENSE` 与 `vendor/` 目录中如实记录。

AI 工具 DeepSeek Harness 在本人设定的目标、约束与验收标准下承担诊断、编码、测试、构建和文档辅助；关键设计、改动取舍与最终结果由本人复核并验收。

> 一句话：codeSkydive 不是让模型多截几张图，而是让本机把意图执行成可验证的结果。
