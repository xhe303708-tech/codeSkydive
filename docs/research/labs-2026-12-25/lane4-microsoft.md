# Lane 4 调研报告：Microsoft 开源 Windows/桌面 Agent 与 UIA + SoM 路线

> 调研日期：2026-12-25。调研方式：网络仅用 general_search / web_fetch 核查 GitHub 仓库、源码文件、论文与官方文档；本地代码仅 Read / Grep，未修改 `codeSkydive-main` 下任何文件，未杀进程、未驱动真实鼠标键盘、未跑 live 测试、未下载模型权重、未调用扣费 API。
> 报告对应赛道：OmniParser v1/v2、OmniTool、UFO / UFO²、Magentic-UI、Windows Agent Arena、Copilot Actions / Windows AI Foundry。

---

## 1. 项目清单与定位（含真实 URL、许可）

| 项目 | 仓库 / 论文 | 类型 | 许可（已核 LICENSE / 模型卡） | 一句话定位 |
|---|---|---|---|---|
| OmniParser v1/v2 | 仓库 https://github.com/microsoft/OmniParser ；论文 https://arxiv.org/abs/2408.00203 ；模型卡 https://huggingface.co/microsoft/OmniParser-v2.0 ；V2 博客 https://www.microsoft.com/en-us/research/articles/omniparser-v2-turning-any-llm-into-a-computer-use-agent/ | 纯视觉屏幕解析（截图 → 可交互元素框 + 文字 + 图标描述） | 仓库代码 LICENSE 为 **CC-BY-4.0**（https://github.com/microsoft/OmniParser/blob/master/LICENSE ）；权重分目录许可见 §5.1 | 把任意多模态 LLM 变成 Computer Use Agent 的通用屏幕解析层；不直接操作系统，只输出结构化元素清单 |
| OmniTool | 仓库目录 https://github.com/microsoft/OmniParser/tree/master/omnitool | OmniParser 配套的 Windows 11 VM 隔离执行器 | 随 OmniParser 仓库代码（CC-BY-4.0） | 在隔离虚拟机里跑 Agent，视觉解析服务与执行主机分离 |
| UFO v1 | 仓库 https://github.com/microsoft/UFO ；论文 https://arxiv.org/abs/2402.07939 | 纯 OS 集成的 Windows Agent（pywinauto + UIA backend） | 仓库 MIT（源码文件头 `Copyright (c) Microsoft Corporation. Licensed under the MIT License.`） | 用 Windows UI Automation 树作为 Agent 的观察与操作层，视觉模型只做规划 |
| UFO² (UFO2: The Desktop AgentOS) | 论文 https://arxiv.org/abs/2504.14603 ；源码仍在 https://github.com/microsoft/UFO ；文档 https://microsoft.github.io/UFO/ | 多 Agent AgentOS：HostAgent + AppAgent，混合 UIA + 视觉解析，隔离虚拟桌面 PiP | 随 UFO 仓库 | 官方明确提出 "hybrid control detection pipeline fuses Windows UI Automation (UIA) with vision-based parsing" |
| Windows Agent Arena | https://github.com/microsoft/WindowsAgentArena | Windows 桌面 Agent 基准（任务集 + 评测） | 见仓库 LICENSE（公开仓库） | 提供 a11y backend 对比（`uia` / `win32`），推荐 `mixed-omni` 混合解析作为对照基线 |
| Magentic-UI | https://github.com/microsoft/magentic-ui | 多 Agent 协作编排框架（Agent Protocol 之上），**不是** Windows 桌面 GUI Agent | 见仓库 LICENSE | 对本仓库的参考价值在多角色/协作编排，不在桌面控件操作 |
| Copilot Actions / Windows AI Foundry（含 MCP on Windows、App Actions、Agent Workspace） | Build 2025 https://blogs.windows.com/windowsdeveloper/2025/05/19/advancing-windows-for-ai-development-new-platform-capabilities-and-tools-introduced-at-build-2025/ ；安全原则 https://blogs.windows.com/windowsexperience/2025/10/16/securing-ai-agents-on-windows/ ；Insider 推送说明 https://blogs.windows.com/windows-insider/2025/11/17/copilot-on-windows-copilot-actions-begins-rolling-out-to-windows-insiders/ ；Ignite 2025 https://blogs.windows.com/windowsdeveloper/2025/11/18/ignite-2025-furthering-windows-as-the-premier-platform-for-developers-governed-by-security/ | 闭箱官方产品/平台（非开源 Agent 代码） | 不适用 | 隔离 Agent Workspace、独立 Agent 账号、MCP 注册表、App Actions 的官方设计参照 |

---

## 2. 核心论点：为什么 UIA + Set-of-Mark (SoM) 比纯像素 grounding 更快更准

### 2.1 纯像素 grounding 的误差链

纯视觉路线（截图 → grounding 模型 → 归一化/像素坐标 → 鼠标注入）每一步都引入误差：

1. **检测误差**：检测框偏离真实控件（自定义绘制控件、图标、小字号、深色模式、缩放/高分屏）；
2. **坐标换算误差**：模型输出归一化坐标（0–1000 或 0–1），再经截图边距、窗口偏移、DPI 缩放换算到屏幕物理像素，任何一环错位都会点偏；
3. **语义歧义**：视觉模型只看到像素，分不清同名按钮、禁用/启用状态、可编辑文本框与静态文字、复选框勾选状态；
4. **推理成本**：每一步都要跑检测/grounding 模型，延迟随屏幕元素数增长。

### 2.2 UIA 提供的结构化信号

UIA（UI Automation）树是操作系统级别的可访问性树，每个元素直接由控件提供方（provider）给出，无需视觉模型推断：

- **Name**：控件可读名称（按钮文字、链接文本）；
- **ControlType**：button / edit / checkbox / list item / menu item 等类型（对应 UFO `CONTROL_LIST` 白名单）；
- **BoundingRectangle**：控件包围矩形（物理像素 `left, top, right, bottom`）；
- **Enabled / IsOffscreen**：是否可用、是否在屏幕外；
- **Pattern 可用性**：该元素支持哪些可执行模式（Invoke / Toggle / SelectionItem / Value / Scroll 等），以及当前状态（ToggleState、Selected、Value）；
- **关系**：父子、菜单归属、列表项归属，避免"点到背景画布"。

### 2.3 SoM 索引点击与"中心零误差"

SoM（Set-of-Mark）做法：在截图上给每个候选元素标注一个编号 `#N`，模型选择编号后，执行端用编号反查元素，而不是让模型复述坐标。

- **UIA 路径**：编号 ↔ UIA 元素一一映射；点击目标坐标取 `BoundingRectangle` 中心：
  `x = (left + right) / 2`，`y = (top + bottom) / 2`（物理像素）。
  该中心来自 provider 上报的矩形，**不存在视觉检测框偏移这一误差源**（即"像素零误差"）；残余风险只剩：provider 矩形本身不准、元素被遮挡/滚动出界、DPI 映射，以及元素中心落在控件空白处（如工具栏按钮边距）。
- **视觉路径**：编号 ↔ 检测框；中心同样取框中心，但框本身有检测误差。
- **对比纯坐标点击**：模型无需在标尺上读数、无需复述 x/y，编号与元素的映射在执行端固化，消除"坐标读错、归一化搞反、y/x 顺序颠倒"这一整类错误。

### 2.4 速度优势

- UIA 树遍历是本地 API 调用，无模型推理；读取 Name / 类型 / 矩形 / Pattern 不依赖视觉模型；
- 视觉模型只在 UIA 覆盖不到的地方补位（自定义画布、图形化控件、Electron 未导出树的部分），候选数和推理量更小；
- UFO² 论文明确把"混合检测管线 + 推测性多动作规划"作为降低逐步 LLM 开销的手段；Windows Agent Arena 把 `mixed-omni` 作为对照基线。

> 结论：UIA 负责"知道是什么、在哪、能不能点"，SoM 编号负责"让模型安全地指到"，视觉模型负责"补 UIA 看不到的表面"。三者分层，比端到端纯像素 grounding 更稳、更快、可验证。

---

## 3. UIA Pattern 机制：官方机制与本机实测差异（必须分开写）

### 3.1 官方机制（Microsoft Learn 文档）

UIA 控制模式（control patterns）是控件把自身可执行动作暴露给自动化客户端的标准化接口：

| Pattern | 官方用途 | 典型控件 | 官方 API 文档 |
|---|---|---|---|
| **InvokePattern** | "Sends a request to activate a control and initiate its single, unambiguous action"；无状态的一次性动作 | 普通按钮、菜单项、可点击图片 | https://learn.microsoft.com/en-us/dotnet/api/system.windows.automation.invokepattern ；Invoke 方法 https://learn.microsoft.com/en-us/dotnet/api/system.windows.automation.invokepattern.invoke |
| **SelectionItemPattern** | 从列表/选项集合中选中一个项（单选、列表项、标签页） | 列表项、单选按钮、TabItem | https://learn.microsoft.com/en-us/dotnet/api/system.windows.automation.selectionitempattern |
| **TogglePattern** | 切换并读取开/关/不定三态 | 复选框、切换开关 | https://learn.microsoft.com/en-us/dotnet/api/system.windows.automation.togglepattern |
| **ValuePattern** | 读写控件当前值（文本框、数字框），绕过键盘逐字输入 | 编辑框、Spinner | https://learn.microsoft.com/en-us/dotnet/api/system.windows.automation.valuepattern |
| ScrollPattern | 滚动容器 | 列表、文档、滚动条 | 模式总览 https://learn.microsoft.com/en-us/windows/win32/winauto/uiauto-control-patterns-overview |

官方设计层面，Pattern 调用走的是 provider 侧接口（`IInvokeProvider.Invoke` 等），**设计上不是鼠标注入**，理论上不经过鼠标移动路径；模式是否存在由控件支持（官方备注：同一行为若已由 ExpandCollapse 等其他模式暴露，则不再支持 InvokePattern；有状态控件用 Toggle/SelectionItem 而非 Invoke）。

### 3.2 本机实测差异（本仓库 `docs/windows-input-spike.md`，第 28–38 行，已逐行核对）

> 实测环境：Windows 11（中文显示语言、100% 缩放），2026-12-16；目标覆盖 Classic Win32（Character Map）、UWP XAML（Calculator）、WinUI 3（Notepad）、DirectUI（Explorer）、Electron（Cursor，`--force-renderer-accessibility`）；目标在后台，spike 自身置顶窗口持有前台。

**a) UIA 读取（不动鼠标、不抢前台）——实测成立：**
- 第 35 行："UIA reads (`ElementFromPoint`, properties) never move the foreground"；
- 读 `ElementFromPoint`、Name、BoundingRectangle、类型等纯属性访问，前台窗口、焦点、光标位置/可见性、剪贴板均保持不变。

**b) UIA Pattern 调用——本机实测中会前移前台/焦点（与"纯接口调用"的理想假设不同）：**
- 第 28 行：`ElementFromPoint` + pattern → "**foreground and focus move to the target**"；
- 第 29 行：目标树内 hit test + pattern（Invoke、Toggle 等）→ 同样"**foreground and focus move to the target**"；
- 第 35–38 行："every UIA *pattern call* tried (Invoke, SelectionItem, ValuePattern.SetValue, ScrollPattern.Scroll) does, on all four apps that support them. The same action through MSAA on the same element does not, so the activation comes from the UIA client path, not from the apps."
- 即：在本机实测栈上，**UIA 客户端路径触发的前台/焦点转移**，而不是应用自身主动抢前台；同一元素改用 MSAA 路径则不前移。

**c) MSAA 路径在 XAML / Win32 后台可用的部分（实测表第 30–31、52 行）：**
- MSAA `accHitTest` + `accDoDefaultAction`：Character Map（Win32）与 Calculator（UWP XAML）在被覆盖时仍 lands；Explorer 列表默认动作是"双击/打开文件"，会误触发并前移前台；
- MSAA `accSelect(TAKESELECTION)`：Explorer 列表项后台可用且不变更前台；
- MSAA `put_accValue`：Notepad 文本框可整段替换且不前移；Calculator 未实现；Electron 拒绝。
- 注意 MSAA 覆盖不全：Notepad 的桥接窗口 hit test 失败；Electron 未找到可用动作。

### 3.3 落地结论（官方 vs 实测，不要混淆）

1. **读取层**：UIA 属性读取安全、后台可用，可放心作为观察/观察补全路径；
2. **动作层**：不要假设"UIA Pattern 一定后台静默"；在本仓库目标栈上 Pattern 调用可能前移前台/焦点，需按本机实测设计：Pattern 优先但配合前台生命周期管理（操作前记录前台、结束后恢复），后台静默需求高的场景回退 MSAA `accSelect` / `accDoDefaultAction` 或 PostMessage 路径；
3. **验证层**：动作是否生效用独立 UIA 读back 判定（显示值、选中项、文档文本、滚动百分比），而不是看前台是否变化——与 spike 第 17–19 行的方法一致。

---

## 4. Chromium / Electron 的 UIA 树稀疏与 Invoke 不响应问题

### 4.1 为什么会稀疏

Chromium 系（Chrome / Edge / Electron 应用）的可访问性树默认**惰性构建**：只有检测到辅助技术（屏幕阅读器等）或显式开启 accessibility 开关时，渲染进程才把 DOM 映射成 a11y 树并桥接到 Windows 的 IAccessible2 / UIA。未开启时：
- UIA 树里只有外壳窗口，网页内容不可见；
- 元素没有 Pattern 或 Pattern 不响应；
- 此时视觉解析（截图 + 检测/grounding）或 CDP（Chrome DevTools Protocol）DOM 路径是唯一可靠入口。

### 4.2 开启方式（已核官方文档）

- **命令行开关**：Chromium 启动参数 `--force-renderer-accessibility` 强制渲染进程生成 a11y 树（Chromium 工具文档 https://chromium.googlesource.com/chromium/src/tools/+/refs/heads/main/accessibility/inspect ）；
- **Electron API**：`app.setAccessibilitySupportEnabled(enabled)` 手动暴露 Chrome a11y 树（Electron 官方教程 https://www.electronjs.org/docs/latest/tutorial/accessibility/ ；API 说明见 https://docs3.w3cub.com/electron/api/app/ ）；Electron 文档注明 a11y 树渲染会显著影响性能，默认不应开启；
- 本机 spike 记录（`windows-input-spike.md` 第 13–14 行）：Cursor（Electron，VS Code fork）正是带 `--force-renderer-accessibility` 启动后读back 才能看到树；未开启时 MSAA/UIA 均未找到可用动作。

### 4.3 兼容性矩阵建议

| 目标类型 | 首选解析 | 首选动作 | 兜底 |
|---|---|---|---|
| Win32 / WinUI 3 / UWP XAML | UIA 树（+ MSAA 补位） | Pattern（注意前台转移）；后台场景 MSAA accSelect / PostMessage | 坐标点击 |
| Chromium 浏览器（Edge/Chrome） | CDP DOM（元素引用） | CDP 元素点击 / 聚焦后键盘 | UIA（已开 a11y）；视觉坐标 |
| Electron 应用 | 先确认 a11y 已开启（开关/启动参数）；未开启则 UIA 树基本为空 | CDP 不可用时回退视觉坐标 | MSAA 动作通常缺失 |
| 自定义画布 / 图形化控件 | 视觉检测 + OCR | 坐标点击 | UIA 仅作名称/归属参考 |

---

## 5. 各项目源码要点与可核查文件

### 5.1 OmniParser v1/v2（源码参数已核）

源码文件：
- 解析主流程：https://github.com/microsoft/OmniParser/blob/master/util/omniparser.py （raw: https://raw.githubusercontent.com/microsoft/OmniParser/master/util/omniparser.py ）
- 标注 / 去重 / OCR 工具：https://github.com/microsoft/OmniParser/blob/master/util/utils.py （raw: https://raw.githubusercontent.com/microsoft/OmniParser/master/util/utils.py ）
- 隔离执行器：https://github.com/microsoft/OmniParser/tree/master/omnitool

**许可矩阵（以 HF 模型卡 `microsoft/OmniParser-v2.0` 与各目录 LICENSE 为准）：**

| 目录 | 模型 | 许可 | 说明 |
|---|---|---|---|
| `icon_detect` | YOLOv8（Ultralytics 代码库）微调可交互区域检测器 | **AGPL-3.0** | 对下游商用构成 copyleft 约束 |
| `icon_detect_v3` | YOLOv9-E（MultimediaTechLab/YOLO，MIT 代码库）微调检测器 | **MIT** | 权重为自包含 TorchScript，运行时只依赖 torch，不需要 ultralytics、不带 AGPL 代码 |
| `icon_caption` | Florence-2 图标描述模型 | **MIT** | 与 v3 检测器搭配得到全 MIT 管线 |
| 仓库代码 | 解析/标注/服务代码 | CC-BY-4.0 | 见仓库 LICENSE |

**已核源码参数（详见 §6 表）：**
- v3 检测器 TorchScript 推理：输入 1280 方形 letterbox（填充灰度 114），置信阈 0.05，NMS IoU 0.45，stride 8/16/32；单类（可交互区域）；
- `omniparser.parse` 内部：视觉框与 OCR 框分别去重，语义框重叠 IoU 阈值 0.7，框内套框判定阈值 0.80，面积 > 0；
- 图标描述裁剪 64×64，caption 批量 128，`max_new_tokens=20`；
- 标注框线宽 `max(2, min(image_size)/3200)`。

### 5.2 OmniTool 隔离思路（已核仓库目录与 README 摘要）

- **执行环境**：Windows 11 运行在 Docker / KVM 虚拟机中（隔离的桌面会话），Agent 操作发生在 VM 内，不直接碰主机桌面；
- **可视化**：NoVNC 只读查看器，人能看 VM 屏幕但不直接在 VM 里操作；
- **服务分离**：`omniparserserver`（视觉解析，可跑在带 GPU 的主机上）与 VM 内执行端分离；Gradio UI 作为交互入口；
- **动作类别**：click、drag、type、scroll、hotkey、open 等，由视觉模型产出动作后在 VM 内执行；
- **对本仓库的参照**：隔离边界 = 执行桌面 / 视觉解析服务 / 人工观察面 三者分离；Copilot Actions 的 Agent Workspace（§5.7）是同一思路的官方产品化版本。

### 5.3 UFO v1（pywinauto + UIA backend）

源码文件：
- 控件包装：https://github.com/microsoft/UFO/blob/main/ufo/automator/ui_control/controller.py
- 候选过滤：https://github.com/microsoft/UFO/blob/main/ufo/automator/ui_control/control_filter.py
- 配置：https://github.com/microsoft/UFO/blob/main/config/ufo/system.yaml

要点：
- 底层用 **pywinauto，backend=`uia`**（UIA）；每个控件包装在 `Controller` 中；
- `click()` 走 pywinauto 控件动作（可用时对应 UIA Invoke 类模式）；`click_input()` 走真实鼠标移动+点击；配置默认 `CLICK_API: "click_input"`、`INPUT_TEXT_API: "type_keys"`（即默认仍以鼠标/键盘模拟为主路径，Pattern 路径可选）；
- `Controller.__init__` 里调用 `set_focus()`——这与本机 spike 观察到的"UIA 客户端路径带来焦点/前台移动"相互印证；
- 文本写入：优先 `set_text`（ValuePattern 类），否则 `type_keys` 逐键输入；
- 候选过滤三类：Text（关键词子串）、Semantic（all-MiniLM-L6-v2 句向量余弦相似度 top-k）、Icon（CLIP ViT-B/32 图标相似度 top-k）。

### 5.4 UFO²（UFO2: The Desktop AgentOS，arXiv:2504.14603）

- 架构：HostAgent 任务分解协调 + 各应用专用 AppAgent；统一 GUI–API 动作层；
- **混合检测管线**：UIA 树与视觉解析结果融合，覆盖不同界面风格；仓库配置 `IOU_THRESHOLD_FOR_MERGE: 0.1`（UIA 框与 OmniParser 框按 IoU 合并）；
- 隔离：Picture-in-Picture 界面在**隔离虚拟桌面**中自动化，Agent 与用户并发操作互不干扰；
- 效率：推测性多动作规划，降低逐步 LLM 调用；
- 评测：20+ 真实 Windows 应用，相较既有 CUA 鲁棒性与准确率显著提升（论文自述）。

### 5.5 Windows Agent Arena（https://github.com/microsoft/WindowsAgentArena ）

- Windows 桌面任务基准；a11y backend 可选 `uia` / `win32`；
- 解析基线提供 `mixed-omni`（UIA + 视觉解析混合）对照；
- 对本仓库的价值：后续可把现有 native-win 观察结果按该基准字段格式对齐，便于横向对比，但本报告未在本机跑任何评测。

### 5.6 Magentic-UI（https://github.com/microsoft/magentic-ui ）

- 构建在 Agent Protocol 之上的多 Agent 编排框架，提供多角色会话/工具调用编排；
- **不涉及** Windows 控件枚举、UIA 或桌面坐标；参考价值限于 Agent 角色分工与消息编排层。

### 5.7 Copilot Actions / Windows AI Foundry（官方产品化设计）

- **Agent Workspace**：独立、策略受控、可审计的隔离环境，Agent 在与用户交互会话分开的桌面实例中操作；
- **独立 Agent 账号**：区别于用户账号，权限受限、可审计；默认关闭，用户授权后启用；敏感动作可要求人工批准；
- **MCP on Windows**：MCP Registry for Windows（ODR）作为 Agent 连接器注册中心，内置 File Explorer、System Settings 等连接器；连接器以 MCP server 形式经 MCP proxy 鉴权/授权/审计；
- **App Actions**：应用把自身功能暴露为 Agent 可发现的动作（App Actions APIs，Windows SDK 10.0.26100.4188+）；
- **Windows AI Foundry**（前身 Windows Copilot Runtime）：Windows ML、Foundry Local、 inbox 模型 API（文本/图像描述/OCR/自定义提示/擦除）、Phi Silica LoRA 等本地推理底座；
- 安全原则：Agent 账号有限权限、最小授权、可撤销、签名可信源、防跨提示注入（XPIA）。

---

## 6. 可直接照搬的参数与算法表

### 6.1 检测 / 去重 / 标注参数（来源已核）

| 参数 | 取值 | 出处（源码/模型卡） | 备注 |
|---|---|---|---|
| 检测器输入尺寸 | 1280（方形 letterbox，填充灰度 114） | OmniParser-v2.0 模型卡 v3 推理示例 | 保持长宽比，左上角对齐填充；居中填充需减去 pad 偏移 |
| 置信阈值（conf/box_threshold） | 0.05 | v3 模型卡；UFO `OMNIPARSER.BOX_THRESHOLD: 0.05` | 小 UI 元素故意低置信；调到 0.1 以上会开始漏掉图标/工具栏按钮/页脚链接 |
| 检测器 NMS IoU 阈值 | 0.45（v3 TorchScript）；Ultralytics predict `iou` 由配置传（UFO 配 0.1） | 模型卡；`omniparser.py` | 两套 NMS 不要混用 |
| 语义框重叠去重 IoU | 0.7（`iou_threshold`，parse 调用默认） | `util/omniparser.py` / `utils.py` | 视觉检测框之间的重叠合并 |
| 套框判定阈值 | 0.80（inner box 被外层覆盖比例） | `utils.py` `remove_overlap_new` | 内层框面积占外层 ≥0.80 时判为冗余 |
| 最小面积 | > 0（面积为 0 的框丢弃） | `utils.py` | — |
| OCR 文本置信阈值 | 0.8（text prediction） | `utils.py` | OCR 框另走 IoU 0.1 去重、box threshold 0.05 |
| 图标描述裁剪 | 64×64；caption batch 128；`max_new_tokens=20` | `omniparser.py` | 控制 caption 延迟 |
| 标注框线宽 | `max(2, min(image_size)/3200)` | `utils.py` | 高分屏可读 |
| UIA↔视觉框合并 IoU | 0.1（`IOU_THRESHOLD_FOR_MERGE`） | UFO `config/ufo/system.yaml` | 低于纯视觉去重阈值，偏向"能合并就合并" |
| SoM 候选类型白名单 | Button, Edit, TabItem, Document, ListItem, MenuItem, ScrollBar, TreeItem, Hyperlink, ComboBox, RadioButton, Spinner, CheckBox, Group, Text | UFO `CONTROL_LIST` | 先按类型过滤再做语义/图标 top-k |
| 语义/图标过滤 top-k | plan 2；semantic 15；icon 15 | UFO `CONTROL_FILTER_TOP_K_*` | 句向量模型 all-MiniLM-L6-v2；图标 CLIP ViT-B/32 |
| 步数/节奏 | MAX_STEP 50；步间等待 1 s；点击后等待 0 s | UFO `system.yaml` | 仅作初始值，需按本机核验 |

### 6.2 坐标与中心算法

- UIA `BoundingRectangle`（物理 px，`RECT`）：中心 `center = ((left+right)/2, (top+bottom)/2)`；
- 视觉检测框（xyxy 或 xywh）：xyxy 中心同上；xywh 为 `(x+w/2, y+h/2)`；
- 归一化换算必须保留截图内容区尺寸（边距排除），编号点击优先于坐标点击；
- 候选过滤字段（动作前批量预校验）：`Name` 非空、`BoundingRectangle` 非空且面积 > 0、`ControlType` 在白名单、`Enabled=true`、`IsOffscreen=false`、目标 Pattern 可用（invoke/toggle/selection/value 按动作类型）、非密码框（类型/名称含 password 时走受保护路径）；Electron 目标先记录 a11y 是否开启。

### 6.3 混合 UIA + 视觉融合策略（照搬 UFO² 思路）

1. **采集**：先读 UIA 全树（类型、名称、矩形、Pattern、状态、启用/离屏）；并行跑视觉检测 + OCR；
2. **合并**：按 IoU ≥ `IOU_THRESHOLD_FOR_MERGE` 配对 UIA 元素与视觉框；配对成功的元素以 UIA 名称/类型/Pattern 为准，视觉框仅补矩形；未配对的视觉框作为"UIA 不可见控件"候选；未配对的 UIA 元素保留（视觉漏检）；
3. **排序过滤**：类型白名单 → 文本/语义/图标相似度 top-k → 帧内编号；
4. **动作选择优先级**：UIA 元素且 Pattern 可用 → Pattern 路径（记录前台/焦点恢复）；后台静默需求 → MSAA/PostMessage；UIA 缺失或 Electron 未开 a11y → 视觉坐标；浏览器 → CDP 元素引用；
5. **验证**：动作后独立 UIA/CDP 读back 对比状态变化；无变化进入无效动作复核（重观察 + 十字标记录点），不盲目重复点击。

---

## 7. 对本仓库的文件级建议（只读核对现有结构后给出）

> 本地路径均在 `codeSkydive-main`；以下为建议方向，未改动任何文件。

### 7.1 Rust `native-win/`（`native-win/src/`）

| 现有文件 | 现状要点（已核） | 建议（对齐 §6 参数与 §3 实测） |
|---|---|---|
| `win/uia.rs` | UIA 遍历 / `InspectElement` 读取 | 元素采集时补充记录：支持的 Pattern 列表、`IsEnabled`、`IsOffscreen`、Selection/Toggle/Value 状态；读取路径与动作路径严格分文件；保持遍历只读 |
| `axfmt.rs` | `MAX_DEPTH=40`、`MAX_ELEMENTS=4000`；类型名词表；行式序列化 | 增加与 UFO `CONTROL_LIST` 对齐的类型白名单过滤；序列化行内带上 Pattern 可用性与 enabled/offscreen 标记，供 Node 层预校验 |
| `win/som.rs` | SoM 标注编号 | 保证"编号 → UIA 元素索引 / 视觉框"映射按帧持久化，编号在帧内唯一；标注与帧尺寸绑定，不跨帧复用 |
| `win/geom.rs` / `win/frame.rs` | 顶层窗口枚举、帧矩形、DPI | 中心计算统一取 BoundingRectangle 中心（§6.2）；矩形校验非空、面积 > 0、离屏过滤 |
| `input/msaa.rs` | MSAA `accHitTest` / `accDoDefaultAction` / `accSelect`；注释明确"不前移前台" | 作为后台静默路径保留；按 §3.2 表格补充适用目标类型与已知失败场景（Notepad 桥接窗口、Electron）；Explorer 列表默认动作"双击打开文件"需在动作描述里标注风险 |
| `input/verify.rs` | 动作后验证 | 采用 spike 方法：独立读back（显示值/选中/文本/滚动）判定 lands，不以前台变化作为生效依据 |
| `input/spike/`（实测代码） | 本机实测来源 | 结论沉淀到文档；后续扩展目标类型时补测 UIA Pattern 前台行为 |

### 7.2 Node `src/`

| 现有文件 | 建议 |
|---|---|
| `src/executor/native.js` | `mark`（SoM 编号）与 UIA `target`（元素索引）保持两类不同标识，不混用；动作前调用预校验字段（§6.2）；失败按 §6.3 优先级回退 |
| `src/executor/native/element-ops.js` | 元素中心计算与 Pattern 触发/坐标点击分流；Pattern 路径前后台记录与恢复挂钩 |
| `src/executor/axframe.js` | `elementCentre` 与 Rust 端中心算法保持一致；帧尺寸用 token 自带尺寸，不用可变的 lastSize |
| `src/executor/canvas-click.js` | 画布/非控件判定逻辑保留；UIA 元素无动作时回退坐标路径的顺序与 §6.3 一致 |
| `src/executor/web-route.js` | Chromium 浏览器优先 CDP DOM 元素引用；记录 Electron 目标 a11y 状态，未开启时不假设 UIA 可用 |
| `src/vision/coords.js` | 归一化/像素/分数坐标换算集中维护；中心换算单一实现 |
| `src/vision/icon-detect.js` / `grounding.js` | 检测器参数做成配置：conf 0.05、NMS IoU 0.45（v3 类）/ 0.1（Ultralytics 类）、语义去重 0.7、套框 0.80；不硬编码 |
| `src/vision/cascade.js` | 级联定位顺序：UIA/CDP 元素 → 描述语义匹配 → 视觉坐标 |

### 7.3 C# WinUI `app-win/`

- C# 层不直接调 UIA，经 native-win 服务协议获取观察与执行结果；
- 诊断/设置界面可暴露：目标应用 a11y 是否开启（Electron 提示需要 `--force-renderer-accessibility` 或 `setAccessibilitySupportEnabled`）、Pattern 优先 vs 坐标优先的开关、上次动作验证结果；
- 隔离/权限相关 UI 文案对齐 §5.7 的 Agent 账号、授权、可撤销原则；三语字符串按仓库既有规范走 `Strings` 资源，不在源码硬编码中文。

---

## 8. 许可与合规注意事项

1. **AGPL 风险**：`icon_detect`（YOLOv8/Ultralytics）为 AGPL-3.0；若本仓库/下游分发要规避 copyleft，检测器选 `icon_detect_v3`（MIT，TorchScript，运行时不引入 ultralytics/AGPL 代码），caption 用 MIT 的 Florence-2；
2. **仓库代码 CC-BY-4.0**：OmniParser 仓库代码以署名方式使用，保留署名说明；
3. **模型权重商用前复核**：以各模型目录内 LICENSE 为准；模型卡记录的许可为调研时点状态，下载/分发前再次核对；
4. **闭箱产品不可照搬代码**：Copilot Actions / Windows AI Foundry 仅作设计参照；
5. 本调研未下载任何权重、未调用模型 API；后续若接入本地检测器，按仓库许可选择 v3/MIT 组合。

---

## 9. 完整 URL 清单

**GitHub 仓库与源码**
- OmniParser 仓库：https://github.com/microsoft/OmniParser
- OmniParser LICENSE：https://github.com/microsoft/OmniParser/blob/master/LICENSE
- `util/omniparser.py`：https://github.com/microsoft/OmniParser/blob/master/util/omniparser.py
- `util/utils.py`：https://github.com/microsoft/OmniParser/blob/master/util/utils.py
- OmniTool 目录：https://github.com/microsoft/OmniParser/tree/master/omnitool
- UFO 仓库：https://github.com/microsoft/UFO
- `controller.py`：https://github.com/microsoft/UFO/blob/main/ufo/automator/ui_control/controller.py
- `control_filter.py`：https://github.com/microsoft/UFO/blob/main/ufo/automator/ui_control/control_filter.py
- `system.yaml`：https://github.com/microsoft/UFO/blob/main/config/ufo/system.yaml
- Windows Agent Arena：https://github.com/microsoft/WindowsAgentArena
- Magentic-UI：https://github.com/microsoft/magentic-ui

**论文 / 模型卡**
- OmniParser 论文（arXiv:2408.00203）：https://arxiv.org/abs/2408.00203
- OmniParser v2.0 模型卡：https://huggingface.co/microsoft/OmniParser-v2.0
- OmniParser V2 博客：https://www.microsoft.com/en-us/research/articles/omniparser-v2-turning-any-llm-into-a-computer-use-agent/
- UFO v1 论文（arXiv:2402.07939）：https://arxiv.org/abs/2402.07939
- UFO² 论文（arXiv:2504.14603）：https://arxiv.org/abs/2504.14603
- UFO 文档站：https://microsoft.github.io/UFO/

**Microsoft Learn / 官方文档**
- UIA 控制模式总览：https://learn.microsoft.com/en-us/windows/win32/winauto/uiauto-control-patterns-overview
- InvokePattern：https://learn.microsoft.com/en-us/dotnet/api/system.windows.automation.invokepattern
- InvokePattern.Invoke：https://learn.microsoft.com/en-us/dotnet/api/system.windows.automation.invokepattern.invoke
- SelectionItemPattern：https://learn.microsoft.com/en-us/dotnet/api/system.windows.automation.selectionitempattern
- TogglePattern：https://learn.microsoft.com/en-us/dotnet/api/system.windows.automation.togglepattern
- ValuePattern：https://learn.microsoft.com/en-us/dotnet/api/system.windows.automation.valuepattern

**Chromium / Electron**
- Chromium a11y 检查工具与开启说明：https://chromium.googlesource.com/chromium/src/tools/+/refs/heads/main/accessibility/inspect
- Electron Accessibility 教程：https://www.electronjs.org/docs/latest/tutorial/accessibility/
- Chromium 可访问性设计文档：https://www.chromium.org/developers/design-documents/accessibility

**Windows 平台 / Copilot Actions**
- Build 2025：Windows AI Foundry / MCP / App Actions：https://blogs.windows.com/windowsdeveloper/2025/05/19/advancing-windows-for-ai-development-new-platform-capabilities-and-tools-introduced-at-build-2025/
- Securing AI agents on Windows：https://blogs.windows.com/windowsexperience/2025/10/16/securing-ai-agents-on-windows/
- Copilot Actions Insider 推送：https://blogs.windows.com/windows-insider/2025/11/17/copilot-on-windows-copilot-actions-begins-rolling-out-to-windows-insiders/
- Ignite 2025：MCP on Windows 公测 / Agent Workspace：https://blogs.windows.com/windowsdeveloper/2025/11/18/ignite-2025-furthering-windows-as-the-premier-platform-for-developers-governed-by-security/

**本地核对文件（只读）**
- `docs/windows-input-spike.md`（第 28–38 行：UIA 读取不前移；Pattern 调用前移；MSAA 对比）
- `native-win/src/win/uia.rs`、`native-win/src/axfmt.rs`、`native-win/src/win/som.rs`、`native-win/src/input/msaa.rs`、`native-win/src/input/verify.rs`
- `src/executor/native.js`、`src/executor/native/element-ops.js`、`src/executor/axframe.js`、`src/vision/coords.js`、`src/vision/icon-detect.js`、`src/vision/grounding.js`
