**项目：** codeSkydive — 面向任意 AI Agent 的本地电脑操作执行层与统一可视化反馈

**赛道：** 第九届传智杯 · AI 创新应用挑战赛（个人赛 / Vibe Coding）

**版本：** codeSkydive 0.0.1（界面显示：比赛测试版本 0.01）

**日期：** 2026-12-27

# 第1章　摘要与范围

## 1.1 问题

computer-use agent 的常见做法是把「观察—思考—动作—再观察」完整放在模型端。任务每增加一步，就多一次截图、模型推理和失败传播的机会；输入焦点、遮挡、权限、DPI 与窗口状态也被要求由模型自行处理。其后果是成本与延迟随步数增长，执行结果难以复核，失败后只能反复试错。

codeSkydive 把这一循环的重心移回本地：模型提交意图，服务完成执行、等待、验证与反馈。它是覆盖 **macOS 与 Windows** 的跨平台软件：两端共享 Node.js 服务、意图级协议、结果契约和调度/验证逻辑；macOS 端已有原生执行器与桌面应用，Windows 端提供本次新增的 Rust helper、WinUI 3 应用和 DSH CUA 反馈。**意图级接口、可验证结果、Windows 原生执行、统一 CUA 反馈**构成本文重点描述的四项能力。

## 1.2 方法

接口层保留两个核心工具：`observe` 返回应用的无障碍树、元素索引、窗口与 frame、可选截图和 OCR 文本；`act` 在一次调用内执行整段步骤计划。服务端按应用泳道调度计划，解析明确目标，按策略路由输入，使用本地状态与前后快照验证结果，并返回统一的五态 `ActionResult`。

执行层由 Windows 上的 Rust helper 完成 UIA、MSAA、Win32、截图与输入；产品层由 WinUI 3 应用呈现命令栏、结果卡与状态；DSH 同源动画器负责桌面、应用与任务栏的统一 CUA 反馈。macOS 作为项目已有平台，只在公开基准对照中出现。

## 1.3 主要贡献

1. **意图级 MCP 契约。** `act` 一次执行多步计划，返回逐步计时、五态结果与计划级效果；`observe` 以读取为主，不移动焦点与指针。
2. **可验证执行闭环。** 以 UIA/AX 读回、快照签名、焦点变化与条件等待判定结果；`confirmed` 不等于“已点击”，`unverifiable` 不会被伪装成成功。
3. **状态与并发安全。** 观察快照、元素句柄与 `capture_id` 具有版本；旧句柄在重新观察后失效；按应用泳道调度并记录 owner，每个请求结束时 `reset`。
4. **Windows 原生执行与安全。** 目标解析区分桌面、应用与任务栏；输入按后台、短时前台与系统输入路由；高危应用、UIPI 与用户活动状态在执行层拒绝。
5. **反馈与执行解耦。** DSH CUA 动画器以窗口/任务栏为目标，点击指令写入即回报可执行状态，真实输入不等待动画；任务栏最小反馈高度补丁为 80→40。

## 1.4 数据口径

本文件中的 **Windows 数据**来自 2026-12-27 当前 Windows 11 x64 工作区的构建、测试与本机运行观测。**macOS 数据**来自仓库公开基准，仅作方法与已有平台的对照，不参与 Windows 结论。两类数据分别在第 7、8 章呈现，统计口径不合并。

# 第2章　总体架构与请求生命周期

![codeSkydive Windows 端分层架构](assets/architecture.png "w=16cm")

## 2.1 模块边界

| 模块 | 主要文件 | 责任 |
|---|---|---|
| 协议与分发 | `src/mcp-tools.js`、`src/mcp-output.js`、`src/tool-dispatcher.js` | MCP 契约、输出模式、工具与运行时组合 |
| 计划与验证 | `src/engine.js`、`src/wait.js`、`src/action-result.js` | 步骤执行、条件等待、结果契约与计划级汇总 |
| 调度与状态 | `src/action-scheduler.js`、`src/lanes.js`、`src/desk.js` | 应用泳道、桌面独占、应用键、owner 与 reset |
| CUA 与本地智能 | `src/cua/`、`src/local/`、`src/vision/` | 显式对象、快照、本地定位、隐私守卫、验证与级联 |
| Windows 执行 | `native-win/src/` | UIA、MSAA、Win32、截图、输入路由与安全 |
| Windows 产品层 | `app-win/src/codeSkydive.Win/` | 命令栏、结果卡、托盘、设置与 CUA 动画器宿主 |

## 2.2 请求生命周期

一次 `act` 的典型路径如下：

1. `observe` 读取应用状态，返回 AX/UIA 文本、元素索引、可选截图与 `capture_id`；只读，不移动焦点或指针。
2. `act` 携带 `app` 与 `steps` 进入该应用的泳道；需要前台的步骤申请桌面独占；动作前可固定 `capture_id`。
3. Engine 逐步解析目标并调用对应 executor；输入路由按目标类型与策略选择后台、短时前台或系统输入。
4. 每步可以用 `wait` 等待条件，也可以由计划级 `until` 做最后校验；等待在本地轮询，视觉条件使用剩余超时作为真实 deadline。
5. 每步产生 `effect`、`route`、`evidence`、`hint`，计划级结果按固定优先级汇总；返回执行后的 AX 树、计时以及失败步骤和截图。
6. 请求结束时在对应泳道执行 `reset`，清理焦点会话、按键状态、临时覆盖、事件绑定与所有者状态。

`act` 的返回结构在 `src/mcp-output.js` 中有明确 schema：`ok`、`effect`、`capture_id`、`app`、`failed`、`total_ms`、`timing`、`events`、`state`、`foreground` 与 `error`。调用方按机器可读字段恢复，而不是解析自然语言。

## 2.3 系统不变量

- **目标显式。** 元素、窗口与快照必须来自同一次观察，不使用隐式的“当前窗口”。
- **动作可追踪。** 每一步都有 `route` 与 `evidence`，失败可以定位到步骤。
- **成功可验证。** `confirmed` 必须有本地证据；没有证据时返回 `unverifiable` 或 `suspected_noop`。
- **请求有边界。** 每次请求结束时 `reset`；并发请求按应用泳道隔离。
- **反馈不越权。** CUA 动画器不参与正确性判断，也不作为输入的前置条件。

# 第3章　意图级协议

## 3.1 observe：只读的可寻址状态

`observe` 的输入为应用名或标识，可选 `screenshot`、`ocr`、`max_width`、`compact`。输出包括 `capture_id`、`app`、`text`、截图元数据与错误信息。`text` 是无障碍树的可寻址表示：元素带索引、角色、名称、值与可用动作；索引可直接用于 `act` 的元素步骤。

当无障碍树内容不足时，服务补充窗口文本或 OCR，并把文本行映射为可点击的像素目标。`screenshot` 与 `max_width` 让调用方在速度与精度之间选择；`compact` 会压缩无障碍树并默认把截图宽度限制到 1280 像素。观察不移动焦点或指针；隐藏应用或关闭的主窗口可以在后台重新打开。

## 3.2 act：一段计划，一次调用

`act` 接收 `app`、`steps`，可选择 `until`、`window`、`timeout_ms`、`screenshot`、`static_layout`、`state`、`max_width`、`compact` 与 `capture_id`。步骤对象支持：

- **点击。** `{click: index | [x, y]}`，可带 `hold_ms`、`modifiers`、`count`、`option`；元素索引也可以是精确的 ID 或名称。
- **输入与按键。** `{type: "..."}`、`{key: "..."}`，可带 `to` 指定聊天窗口；密码填充使用独立步骤并禁止记录明文。
- **滚动与拖拽。** 带目标、方向、页数或起止点；`strokes` 与 `draw` 用于画布类任务。
- **定位点击。** `{locate_click: "描述"}` 由视觉定位后点击，随后应使用 `wait` 验证。
- **条件等待。** `{wait: condition, timeout_ms}`；条件可使用 `ax_contains`、`ax_absent`、`screen_changed` 或 `vision`。

`static_layout: true` 允许连续的 `locate_click` 在一帧上并行定位，适合控件布局稳定但单项视觉推理较慢的场景。`capture_id` 是可选的乐观并发控制：观察随后被更新时，带旧 `capture_id` 的索引步骤会快速失败，而不是点击重新编号后的元素。

## 3.3 until 与等待语义

`until` 是计划完成条件，`wait` 是步骤内条件。四类条件在本地轮询：

| 条件 | 语义 | 关键约束 |
|---|---|---|
| `ax_contains` / `ax_absent` | 无障碍树包含或不再包含指定文本 | 以读取到的真实 AX/UIA 文本为准 |
| `screen_changed` | 画面签名相对动作前基线发生变化 | 必须先取得动作前基线，缺失时直接报错 |
| `vision` | 视觉模型回答是/否问题 | 使用剩余超时作为真实 deadline，防止模型挂起拖长总超时 |

等待不是固定睡眠。条件成立立即返回；超时返回 `suspected_noop` 并附带轮询次数与最后证据。这样“等待完成”和“已经执行”可以区分，超时也不会伪装成执行成功。

## 3.4 ActionResult：五态与计划级汇总

`src/action-result.js` 定义的契约是所有执行路径的共同语言：

| `effect` | 判定依据 | 典型情况 |
|---|---|---|
| `confirmed` | 有本地回读或确定性证据 | AX 文本匹配、菜单项被选中、条件满足 |
| `partial` | 动作只落地一部分 | 中断的输入、部分完成的拖拽；继续前需重新观察 |
| `unverifiable` | 已送达但无可靠回读 | 普通按键、部分视觉定位点击 |
| `suspected_noop` | 有条件判断但结果未发生 | 点击点被遮挡、条件超时未变化 |
| `refused` | 权限、策略或目标限制 | 需要前台、UIPI、受保护目标、高风险应用 |

计划级效果按固定优先级汇总：任一 `refused` 则计划 `refused`；否则任一 `partial` 为 `partial`；否则任一 `suspected_noop` 为 `suspected_noop`；否则任一 `confirmed` 为 `confirmed`；其余为 `unverifiable`。这意味着“最后一步成功”不会掩盖中间的拒绝或部分执行。

## 3.5 快照、所有权与并发边界

`src/cua/snapshot.js` 为每次观察生成快照，元素目标必须属于该快照的窗口。新的观察会立即使旧快照与旧元素句柄失效；跨窗口引用在进入执行器前被拒绝。`src/action-scheduler.js` 为每个应用记录最近一次读取或修改的 owner；带索引的请求若发现 owner 已变，会返回“索引可能已变化，请重新观察”的错误，而不是继续执行。

请求级 `reset` 由调度器在泳道退出时执行；内置 Agent 一轮内的多次工具调用共享 lane，轮末按本轮触碰过的应用收尾。这解决了多 Agent 并发时的三类污染：元素重新编号、焦点/按键状态泄漏，以及请求之间未释放的覆盖层。

# 第4章　本地智能、验证与隐私

## 4.1 级联定位

定位优先级是本地元素、文本与规则，其次本地视觉模型，最后云端视觉模型。`src/local/` 负责本地感知、文本匹配、隐私守卫、回放缓存与验证；`src/vision/cascade.js` 负责级联与回退。坐标约定、token 尺寸与源帧映射在 `src/vision/coords.js` 等文件中统一，避免截图尺寸、窗口 frame 与点击坐标之间的隐式换算。

这个顺序不只是“省 token”：常见而可结构化的目标留在本机，视觉模型只处理无法从无障碍树解析的场景，每次升级都有明确的输入、证据与预算。

## 4.2 前后快照验证

点击验证使用动作前后的快照对比，信号包括亮度签名或像素区域变化比例、焦点 UIA 节点的标签/角色/值，以及目标是否消失。实现中：

- 像素区域变化以 **2%** 为最低证据阈值，低于阈值不宣称画面已变化；
- 焦点变化通过标签、角色与值三项比较，避免只凭焦点句柄变化误判；
- 目标消失可以独立构成变化证据；
- 没有像素比例、焦点信号或目标消失信息时，结果为 `unknown`，而不是“未变化”或“已变化”；
- `expectedMet` 只在提供明确期望时返回，避免把“画面变了”误认为“任务完成”。

验证结果用于恢复阶梯：在两次本地重试预算内尝试重新感知、缩放与重试；预算耗尽且隐私检查通过后，才考虑升级。每次升级只携带压缩到 600 字符的错误摘要与必要时的一张新截图，而不是整段屏幕历史。

## 4.3 隐私守卫与 Device-Cloud Collaboration

`src/local/privacy-guard.js` 采用 fail-closed 策略：聚焦控件是密码字段、前台进程是密码管理器/凭据代理，或窗口标题匹配登录/凭据提示时，云端请求被拒绝。它同时把屏幕文本转义并包裹为不可信内容，避免屏幕上的字符串改变本地模型的任务或权限判断。

DCC 提供三种策略：

| 模式 | 计划 | 感知与验证 | 云端升级 |
|---|---|---|---|
| `dcc-hybrid` | 云端 planner | 本地感知、grounding 与监控 | 本地阶梯耗尽且隐私检查通过后 |
| `cloud-plan-local-perceive` | 云端 planner | 本地感知、定位与验证 | 计划阶段即使用云端 |
| `local-only` | 本地 planner | 本地感知、grounding 与验证 | 禁止云端 planner；卡住后询问用户 |

`beforeCloudRequest` 在发送前做策略检查；`local-only` 直接拒绝，隐私上下文被标记为敏感时失败关闭。由此，“本地优先”落实为可验证的调用边界，而不是模型的自我声明。

## 4.4 显式 CUA 对象

`src/cua/` 为每个 owner 维护应用、窗口与快照对象。一次操作有单调递增的 `opId`；窗口句柄绑定应用名、PID 与窗口 ID；快照包含捕获 ID、尺寸与元素集合。输入在执行前验证目标元素属于当前快照、属于同一窗口；不满足条件时不进入 executor。响应中如果发现窗口归属 PID 或句柄不一致，立即返回窗口错误，而不是静默回退到“主窗口”。

# 第5章　Windows 原生执行层

## 5.1 helper 与协议

`native-win/` 是 Rust 编写的 Windows 原生 helper，通过命名管道与 Node 服务交换 JSON-lines 请求。操作覆盖 UIA 树与元素属性、MSAA 回退、窗口枚举与句柄、焦点、光标、命中测试、Win32 消息、图形捕获、OCR 与输入。helper 使用多工作线程，并为每个线程保持 COM/UIA 客户端上下文；同一进程内使用手势锁，跨进程的前台动作由桌面级独占锁协调。

命名管道的服务端在连接阶段校验客户端 SID 与完整性级别，只接受同一用户、至少中等完整性的客户端。执行前校验目标进程完整性不高于 helper 自身；UIPI 阻止的操作返回结构化失败，而不是在更高权限下重试。

## 5.2 目标解析

Windows 目标解析按以下顺序进行：

1. 步骤显式给出的 HWND 与窗口框；
2. 该应用缓存 frame、应用名或窗口类匹配；
3. 最后才回退到屏幕点上的窗口。

解析过程排除自身窗口、shell overlay 与透明工具窗。桌面目标返回 `Progman` / `WorkerW` 全屏框；主任务栏返回 `Shell_TrayWnd` 框，副屏任务栏使用 `Shell_SecondaryTrayWnd`；普通应用返回目标窗口 HWND 与窗口框。

任务栏是系统表面，不是普通应用进程。Windows helper 在 `native-win/src/win/apps.rs` 中把 `taskbar`、`任务栏`、`工作列`、`Shell_TrayWnd` 等别名解析到 explorer 的主任务栏；`router_input.rs` 对主任务栏左键单击强制使用 shell click，因为 UIA Invoke 在该场景只改变按钮选择态而不会激活目标应用。任务栏点击后不恢复旧前台会话，避免用户刚激活的窗口立即被切走。

## 5.3 输入路由

| 路径 | 适用目标 | 策略与边界 |
|---|---|---|
| 后台输入 | 有可访问控件、能接受消息/UIA 的应用 | 不移动物理鼠标、不抢焦点；不支持的目标返回 `needs-focus` |
| Chromium/Electron 短时前台 | 非高风险的浏览器/Electron 窗口 | 仅在前台必要时使用；进入前检查用户活动与游戏前台；结束后恢复原前台 |
| 显式系统输入 | 必须真实键鼠的目标 | 受 `systemInput=ask/allow/deny` 控制；持独占锁；真实 SendInput |
| 任务栏 shell click | 主任务栏左键单击 | 真实 shell 点击；不依赖 UIA Invoke 的选择态 |

`brief_focus` 只用于非高风险的 Chromium/Electron：进入前用 `GetLastInputInfo` 与低级钩子检查用户最近输入；用户刚有键鼠活动时先短暂让位，仍活跃则返回 `user-busy`；游戏在前台时直接拒绝。焦点改变、物理输入与恢复放在同一段独占区间内，避免其他请求在前后台切换之间插入输入。

## 5.4 并发模型

Node 侧的应用泳道保证同一应用的请求串行、不同应用的后台请求并行；桌面级独占锁只在需要前台的请求上获取。Rust 侧在进程级手势锁与桌面 `GATE` 上再次收窄临界区：用户活动等待与动作后的视觉采样在锁外，锁内只保留改变焦点与发送输入的核心段。物理输入与焦点路由独占 `GATE`，后台输入共享它，从而避免另一个请求的焦点恢复打断前台输入。

## 5.5 安全与拒绝边界

- **高风险目标默认拒绝。** 终端、密码管理器、同意界面与远程控制界面不作为普通自动化目标。
- **完整性检查。** 中等完整性 helper 不能驱动高完整性窗口；失败返回 `permission`/UIPI 原因。
- **用户活动优先。** 用户正在使用键盘/鼠标或游戏在前台时，系统延迟或拒绝需要前台的输入，并在结果中写明 `user-busy`。
- **输入模式可控。** `auto` 后台优先，`background` 绝不物理/前台，`system` 显式物理；默认 `auto + ask`，配置写入采用原子替换，读取容忍缺失或损坏。
- **状态必须收尾。** 每轮结束调用 `reset`；内置 Agent 也通过按应用收尾避免按键、焦点与事件绑定泄漏。

这些约束写入 Rust 与 Node，而不是只写在 Prompt 中。模型可以请求目标，但不能绕过执行层的拒绝。

# 第6章　统一 CUA 反馈与产品层

## 6.1 反馈架构

Windows 版优先使用 DSH 同源动画器（`vendor/cua-animator/`，MIT）。它作为独立进程运行，接收 JSON-lines 指令，绘制虚拟指针、按压/波纹、拖拽连线、目标窗口边框与提示条。动画器不可用时，`CursorCompanion` 回退到旧的 helper 光标或进程内光标，但不会同时绘制；DSH 激活时会停止旧光标。

## 6.2 目标绑定

步骤事件需要同时告诉反馈层“操作哪个应用、哪个窗口、哪个点”。`src/step.js` 的元素分支在计算元素中心时保留 `window` 与 `window_frame`；C# 侧的 `CuaTargetResolver` 优先使用步骤中的 HWND/frame，其次缓存 frame 与应用名，最后才使用屏幕上点击点处的窗口。它还会排除自身窗口、overlay 与不可见窗口，并校验点是否在窗口框内。

因此，桌面、应用与任务栏共用同一个动画器，但目标不同：桌面使用 `Progman` 全屏框；应用使用目标 HWND 的窗口框；任务栏使用 `Shell_TrayWnd` 框。Windows 11 主任务栏高 48 px，上游动画器只在目标高度 ≥80 px 时显示反馈；本地补丁把高度门槛改为 40 px，宽度仍要求 80 px，使任务栏可以出现同一套指针与边框，而不必另写 UI。

## 6.3 非阻塞语义

反馈与执行是两条路径。`DshCuaAnimatorClient.PlayAndSettle` 在把点指令写入动画器后立即调用 `onReady`；动画器在动作分发点回复后才进入保持/淡出流程并点亮目标边框。服务据此派发真实输入，不等待动画完成。补丁同时缩短了头部移动与点击后的延迟，使视觉反馈尽量贴近毫秒级的真实动作。

`act` 引擎发出的 `step` 事件是视觉提示，不阻塞输入；内置 planner 在 HUD 光标监听存在时可以携带 `cursor_id` 并等待回执，没有监听时立即返回。这个选择的代价是动画不是“输入发生”的严格证明，收益是反馈不会拖慢执行，也不会成为执行失败的原因。正确性仍由第 3、4 章的回读与结果契约保证。

## 6.4 HUD 与快速路径

WinUI 3 HUD 由命令栏、结果卡与状态组成。结果卡保留用户原始指令，显示运行状态、答案与失败原因；托盘提供停止、运行环境、设置与更新；启动页在服务就绪前给出确定的启动状态并移交 HUD。产品层展示同一套服务状态，不在前端伪造成功。

服务为意图明确的命令提供本地快速路径：纯“打开某应用”可以在语音结束前启动并以 0 模型轮次收尾；“打开浏览器/访问已知站点/搜索”走本地 `openWeb`，页面确认后返回。Windows 当前观测中，纯打开记事本为 0 模型轮次、0 tool calls、5 ms 收尾；启动开场约 0.686 s 出现，约 2.4 s 移交 HUD。复杂句与未知站点仍交给 planner。

# 第7章　工程验证

## 7.1 Windows 当前构建

| 项目 | 命令 | 结果 |
|---|---|---|
| Node 全量测试 | `node test/run.js` | 1343 项，1336 通过，7 跳过，0 失败 |
| TypeScript | `npm run typecheck` | 通过 |
| Rust helper | `cargo test --manifest-path native-win/Cargo.toml` | 105 通过，0 失败 |
| WinUI Release | `.\app-win\build.ps1` | 0 错误，42 个既有分析器警告 |

Node 测试覆盖协议、结果契约、验证、快照、线程/泳道、CUA 对象、Windows 任务栏与产品行为；Rust 测试覆盖 Windows 原生路径。WinUI 的 42 条警告是现有分析器告警，本材料不把它们写成“零警告”。

## 7.2 关键回归

| 行为 | 测试 |
|---|---|
| 结果五态与计划级汇总 | `test/action-result.test.js` |
| 快照验证与期望判定 | `test/verify.test.js` |
| 本地隐私守卫与 DCC | `test/local-privacy-dcc.test.js` |
| 新观察使旧快照失效、跨窗口拒绝 | `test/cua-objects.test.js` |
| 应用泳道与每应用 reset | `test/lanes.test.js` |
| 元素中心步骤保留 window/frame | `test/step-resolution.test.js` |
| 任务栏别名、真实 shell click、统一动画器 | `test/win-taskbar.test.js`、`test/cua-animator-ui.test.js` |
| 启动页、结果卡、托盘、版本与快速路径 | `test/win-launch-intro.test.js`、`test/win-output-card.test.js`、`test/win-tray-menu.test.js`、`test/voice-loop-*.test.js` |

## 7.3 Windows 运行观测

| 观测项 | 结果 |
|---|---|
| 启动开场 | 约 0.686 s 出现，约 2.4 s 移交 HUD |
| 纯打开记事本 | 0 模型轮次、0 tool calls、5 ms 收尾 |
| 桌面目标框 | `Progman`，`0,0,1920,1080` |
| 应用目标框（计算器） | `198,359,322,534` |
| 任务栏目标框 | `Shell_TrayWnd`，`0,1032,1920,48` |

这些是本机、本分辨率与 DPI 下的记录，用来说明当前实现的可运行路径；它们不等价于所有 Windows 环境的性能保证。

# 第8章　Windows 与 macOS 数据对照

## 8.1 Windows 当前构建（本次开发）

Windows 的直接证据是构建、回归与运行观测：Node 1343 项（1336 通过、7 跳过、0 失败）、TypeScript 通过、Rust 105 通过、WinUI Release 0 错误、42 个既有分析器警告；纯打开应用 0 模型轮次、5 ms 收尾；桌面、应用与任务栏目标框均能被解析并绑定到同一套 CUA 反馈。Windows 尚无完整的长任务任务集基准，因此不报告 Windows 任务成功率或成本中位数。

## 8.2 macOS 公开基准（仅作对照）

| 指标 | codeSkydive | 对照 | 口径 |
|---|---|---|---|
| Mac 日常任务 | 10/10，中位 5.3 s | Skydive 9/10、10.2 s；Freefall 4/10、14.7 s | 10 项任务、独立回读 |
| 模型轮次 | 3 | 分步 computer use 7 | 同任务、macOS、4 次 |
| 任务时间 / 成本 | 19.6 s / $0.17 | 22.9 s / $0.43 | 同上 |
| 四模型 × 三工具 | 108 次运行全部通过；中位 12.2 s / 21,857 tokens | agent-desktop 18.9 s / 73,378；Cua Driver 38.8 s / 228,887 | 独立回读、全部通过 |
| 本地 grounding | 20/20 命中；流式 557 ms、非流式 692 ms | — | Qwen4，20 个按钮 |
| Built-in agent（Calculator） | local Qwen4 9/10、5.0 s；Gemma 4 26B 10/10、19.9 s；Gemini Live 10/10、2.9 s | — | 各 10 次、显示独立核验 |

## 8.3 对照边界

Windows 数据回答“当前 Windows 实现能否构建、能否通过回归、能否执行真实目标”；macOS 数据回答“在已有平台的公开基准中，意图级调用与本地验证达到什么量级”。任务集、模型、操作系统和统计方法不同，不能互相换算。把 macOS 的成功率写进 Windows 结论，或者用测试数量替代任务成功率，都不成立。

# 第9章　讨论、边界与结论

## 9.1 关键取舍

| 取舍 | 本项目的选择 | 理由 | 代价 |
|---|---|---|---|
| 后台 vs 前台 | 默认后台，必要时才前台 | 不抢用户鼠标与焦点 | Chromium/Electron 部分目标需要短时前台 |
| 反馈 vs 执行 | 反馈不阻塞输入 | 不把动画变成延迟或失败源 | 动画完成时刻不等于输入时刻，需靠目标绑定保证可解释 |
| 本地验证 vs 模型自证 | 本地回读优先 | 不增加模型轮次，结果可复核 | 无回读的动作只能标为 `unverifiable` |
| 自动重试 vs 结构化失败 | 区分五态，必要时重新观察 | 避免重复输入与错误放大 | 调用方需要处理不同状态 |
| 本地优先 vs 云端能力 | 本地匹配/视觉优先，受控升级 | 隐私、延迟与可解释性 | 本地模型覆盖面与质量有限 |

## 9.2 限制

Windows 端仍为 preview。Chromium/Electron 后台路径在缺少 CDP 时可能需要短时前台；高完整性窗口、UIPI、系统安全界面与部分 UWP/XAML 控件存在真实限制；用户正在输入或游戏在前台时，需要前台的请求会延迟或被拒绝。远程规划模型的 first-token 延迟可能主导体感。Windows 尚无完整长任务基准，同机跨配置的稳定性数据仍需补齐。

## 9.3 下一阶段

1. Windows 长任务评测：按任务类型、步数、结果效果与恢复次数统计，并公开任务定义与判定脚本。
2. CI 桌面冒烟：在 Windows runner 上覆盖启动、健康、目标解析、任务栏点击、结果卡与 reset。
3. 扩展 UIA/后台输入覆盖：补齐 UWP/XAML、Chromium 与自绘控件，保留每条路径的拒绝原因。
4. 强化 local-first 与隐私：扩大本地匹配覆盖，减少云端升级，输出可核查的守卫证据。
5. 版本化发布与安装包，提供可复现的发布说明与回滚路径。

## 9.4 结论

codeSkydive 在 Windows 上实现了从意图到执行、验证与反馈的完整闭环：意图级 MCP 减少了模型轮次，五态 `ActionResult` 让成功与失败可区分，快照与所有权机制支撑并发安全，Rust helper 把 Windows 目标、输入与安全边界落到执行层，DSH CUA 动画器为桌面、应用与任务栏提供统一且不阻塞执行的反馈。Windows 当前构建已通过测试与构建验证；macOS 公开基准作为独立对照保留，二者不混淆。

## 9.5 参考资料

- 源码与测试：`src/`、`native-win/`、`app-win/`、`test/`；
- 结果契约：`src/action-result.js`；协议 schema：`src/mcp-tools.js`、`src/mcp-output.js`；
- 研究记录：`docs/research/`；
- AI 协同与证据：`03-ai-collaboration-report.md`、`prompts/`、`evidence/`；
- 复现：`04-10-minute-reproduction.md`。

# 附录　AI 协同、约束与可复现性

## A.1 上下文与 Prompt 设计

本项目把 AI 作为编码代理，不作为独立作者。上下文由四类材料组成：仓库中的接口与测试（`observe`/`act`、`ActionResult`、快照、泳道与 `reset`）；真实 Windows 运行记录与 trace；用户对问题的复现、否决与验收；仓库的平台、隐私与文档规则。Prompt 要求 AI 先定位根因、做最小修改、补可重复的测试，而不是“重写全部”。

三个核心迭代保留用户 Prompt 与处理链：A，应用内光标与任务栏——用户报告光标不动、任务栏图标点不开并要求统一动画器；AI 先检查元素步骤的元数据，在 `src/step.js` 找到 `window`/`window_frame` 丢失，再检查任务栏语义并改为真实 shell click，最后统一 DSH 动画器；人用真实 Windows 桌面验收。B，启动页——用户否决“AI 味”设计，AI 按 Material 3 的 loading/motion 原则重做并支持减弱动效。C，版本与入口——用户要求版本统一与删除“新功能”，AI 追踪版本字段及启动、资源、打包链路。`prompts/01`–`04` 第 1 节保存整理后的用户 Prompt，文末附录逐字保留原始口述，`prompts/00` 与 `evidence/` 保存原始对话链和脱敏会话；整理稿不冒充逐字原话。

## A.2 AI 生成代码的架构约束

Node 服务、Rust helper 与 WinUI 3 宿主保持分层；意图级接口只暴露 `observe`/`act` 与发现工具；每步结果必须进入五态 `ActionResult`；目标必须显式绑定窗口/frame/快照，不能依赖“当前窗口”；每请求必须 `reset`；输入路由、UIPI、高危目标与用户活动检查写在 Rust 与 Node，而不是只写在 Prompt。回归测试 `action-result`、`verify`、`cua-objects`、`lanes`、`step-resolution`、`win-taskbar`、`cua-animator-ui` 等锁定这些边界。

## A.3 可复现性

Windows 路径：`npm ci` → `cargo build --release --manifest-path native-win/Cargo.toml` → `.\app-win\build.ps1` → 启动 → `/health` 与 `doctor` → 计算器/任务栏/纯打开应用 → `node test/run.js`、`npm run typecheck`、`cargo test`。当前结果：Node 1343 项（1336 通过、7 跳过、0 失败）、TypeScript 通过、Rust 105 通过、WinUI Release 0 错误、42 个既有分析器警告；纯打开记事本 0 模型轮次、0 tool calls、5 ms。仓库须以细粒度 Git 历史记录真实演进；Windows 尚无长任务基准，macOS 公开基准单独列出，不冒充 Windows 结果。
