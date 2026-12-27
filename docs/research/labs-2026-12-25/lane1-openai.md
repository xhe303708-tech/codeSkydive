# Lane 1 — OpenAI Computer Use / Operator / CUA / 桌面端 Skydive 深度调研与 Windows 落地简报

> 赛道目标：搞清 OpenAI Skydive / CUA 为什么“点击快、点击准、有可见光标”，并把可直接照搬的参数、算法与链路设计落到我们的 **C# WinUI 3（`app-win`）+ Node 服务（`src/`）+ Rust 执行器（`native-win`）**。
> 调研时间：2026-12-25（UTC+8）。全程只读调研：未修改仓库任何文件、未杀进程、未驱动本机键鼠、未跑 live 测试。
> 代码行号基准：仓库在调研期间有并行 lane 持续改代码（关键 Node/C# 文件于 **2026-12-25 23:03:24** 被并行改造更新，`native-win` 输入层多数文件保持 05:19–13:46 版本）。本报告 **§0.6/§6 已按 23:20 最终磁盘快照复核修订**，并明确区分“并行 lane 已落地项”与“截至 23:20 仍存在的剩余断点”；实施前请再按函数名复核行号。

---

## 0. 核心结论（先看 8 条）

1. **Skydive 的 17×/26× 快在“连接与流”，不是单纯换了个更会点鼠标的模型。** 官方对照组是**同一个模型 GPT‑6.1 Terra**（在旧 ChatGPT computer use Fast 档 vs Skydive Default/Fastest）：响应时延快 **17× / 26×**，但端到端 OSWorld 2.1 任务时间是 **11 分钟 → 约 2 分钟（>5×）**，准确率官方只说“与同一模型相近（similar）”，**未公布通过率**。核心差异是：旧方案“模型请求截图 → 截图 → 上传 → 推理 → 执行”往返循环，Skydive 改成 **全桌面实时视频流持续进模型（动作执行期间也看）+ 语音直接以 audio tokens 流式进模型（不过 ASR 文本序列化）+ 重做推理栈与模型-电脑连接器**。
2. **点击快 ≠ 页面响应快。** 官方限制原文明确承认：“Skydive still has to wait for apps and websites to respond just as you do.” 页面主线程卡死、图片懒加载、Chromium 后台渲染节流、UAC 安全桌面时，Skydive 也会慢。OpenAI 解法是**时间戳与代际门控**：动作绑定捕获时间/`displayGeneration`/`steeringRevision`（后两者来自 macOS 客户端字符串静态分析，见 §4.3），画面没变或版本过期就不点旧坐标。
3. **精度来自“训练 + 原图细节 + 元素/快照缓存一致性”三件套，不是网格贴纸。** CUA 用 SL 学基础屏幕感知与像素点击、RL 学错误纠正（Operator System Card 原文）；GPT‑6 Astra 的 ScreenSpot‑Pro（无工具）官方成绩 **92.7%**（GPT‑5.6 Sol 为 **76.9%**）。API 侧官方要求 `detail: "original"`、禁用 `high/low`，缩图甜点分辨率 **1440×900 与 1600×900**；缩图后必须按比例映射回原图坐标。Codex 内置 Computer Use（`@oai/sky`）则用短期 `element_index`（树修订 lineage 内的 ID）+ 动作前失效重定位 + Windows `screenshotId`/`snapshotRevision`/`bounds`/进程一致性检查。
4. **动作批处理在 GA API 是原生 `actions[]`，在 CodeAct 是“代码里写循环”。** GA `computer` 工具一次 `computer_call` 返回有序 `actions[]`（如 `click` 紧跟 `type`），宿主顺序执行完再回一张截图；旧 `computer-use-preview` 每 call 只有单个 `action`（模型 `computer-use-preview-2025-03-11` 已关停）。更值得注意的是：**OpenAI 官方主指南当前对 `gpt-6-astra` 明确写“we recommend code execution. The `computer` tool remains supported as an alternative”**——让模型在持久 JS/Python runtime 里写代码调 Playwright/PyAutoGUI、一次跑循环、自检每步效果、只把需要的文本/截图传回模型，官方定位就是减少模型往返。
5. **“自己的光标”在官方 Skydive 里主要是视觉/叠加层身份，底层仍接管系统指针。** 官方帮助页写 “Skydive can use its own cursor to make the change”，也写 `Skydive will always prioritize user inputs over agent inputs`；但同时帮助页明确写：**“Moving your mouse or typing can pause Skydive, but some actions may continue. When you stop moving your mouse, Skydive may take control of the pointer again.”** 也就是说，OpenAI 原生方案是**同一桌面指针 + 用户优先抢占/暂停**，不是“两套互不干扰的鼠标”。用户要的“我干我的他干他的（绝不抢我物理鼠标）”必须**比官方 Skydive 多做一层**：默认走后台定向输入（CDP / MSAA / PostMessage / 不抢焦点的元素模式），只在所有后台路线都失败且获得授权时才短暂前台物理输入。
6. **我们仓库里“用户鼠标被抢/虚拟光标看不见/页面像卡死点不动”的根因在代码里能逐条定位：**
   - **（并行 lane 已于 23:03 修复项）** 早期快照中 `run-tools.js` 每次动作前强制 `focusApp → focusSession("begin")` 拉前台、`clickMarkCall` 硬编码 `route:"physical"` 且不发 `step` 的问题，在 23:03:24 快照中**已修复**：`run-tools.js:85` 对 `observe/click/scroll` 默认直接跳过 `focusSession`（除非 `CODESKYDIVE_LEGACY_FOCUS=1`）；`clickMarkCall`（`:214-241`）已改为 `route = CODESKYDIVE_CLICK_ROUTE || "background"`，加了 `captureId` 陈旧校验与点击前发 `step` + 120 ms 预滑行等待；`engine.js:111` 也对坐标点击加了 95 ms 预滑行等待。
   - **（截至 23:20 仍存在的核心抢鼠标根因①：type/key/drag 根本不带 `route`！）** 23:03 的修复只改了 `click`（`engine.js:116` 默认 `background`），而 `src/executor/native.js:217` `type`、`:219` `key`、`:220` `drag` 发给 Rust 的请求**仍不带 `route`**（除非显式传）；Rust `native-win/src/win/router_input.rs:98`（type）、`:108`（key）、`:77`（drag）`unwrap_or("auto")` 默认走 `"auto"` → **`:103` `foreground::ensure_for_click` + `:104` `physical_type` / `:111` `physical_key` / `:83` `physical_drag`（真实全局 SendInput，抢前台+动全局光标）**！此外 `engine.js:116` 只要 click 带 `modifiers` 或 `option` 就改 `route="auto"`，到 Rust `:158` 同样落入 `physical_click`。
   - **（截至 23:20 仍存在的核心抢鼠标根因②：Chromium 后台回退 `brief_focus`）** 即便 `route="background"`，遇到 Chromium/Electron 子表面（`native-win/src/input/mod.rs:124` `Kind::Chromium`，默认 Chrome/Edge 没开 `--remote-debugging-port` 时 CDP 不可用）走 `brief_focus::click`：`native-win/src/input/brief_focus.rs` 抢 **全局独占 `GATE.exclusive()`**（阻塞所有其他 app 后台动作），临时聚焦目标窗后固定 sleep 60 ms + 真实 SendInput 移动光标 + sleep 50 ms + `SetCursorPos` 恢复 + sleep 20 ms——**每次点击至少 130 ms 固定 sleep，并瞬间移动用户物理鼠标**。
   - **（截至 23:20 仍存在的“点不动”根因）** XAML 表面后台仅支持无修饰普通左键 MSAA（`input/mod.rs:114-122`），`Esc/Return/Tab/方向键/组合键/滚轮/拖拽` 全部报 `needs-focus`；Message 表面 `PostMessage` 对部分自绘/Chromium 类名会被静默丢弃；同时 `router_input.rs:152-154` 把所有 `route="background"` 的结果**一刀切覆盖为 `verified:false, effect:"unknown"`**，模型不知道点没点成功，容易重复点或换路线。
7. **虚拟光标视觉层本身是纯分层窗、不动真鼠标（且已有预烘焙脉冲动画 `PulseClick()`），剩余断点在事件覆盖与可见性参数。** 最终快照 `AgentCursorWindow.cs:102-105` 用 `WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE` 分层窗 + `SW_SHOWNOACTIVATE`（`:142`），16 ms 滑行定时器，收到带 `point` 的 `step` 时触发 `PulseClick()`（`:154,167-188`），完全不碰物理鼠标。仍然“语音时看不到/截图里看不到/体感弱”的真实原因（与 lane7 交叉核实）：① **早期语音 `early.js:88-100` open 与 `:113-122` undo 不走 `engine.plan` 也不发 `step`**（用户说“打开相册”时光标根本不出现/不动）；② `type/key/scroll` 步骤本身 `point` 为 `null`（`engine.js:121-127`），未观察到帧时 `point=null` 会回退到物理光标旁偏移位（`AgentCursorWindow.cs:113-119`）或不触发脉冲；③ `HudWindow.Wire.cs:11` 非忙时空闲 **3.5 s** 即销毁光标，模型思考/等页面加载稍久光标就消失（对应 `gaps.md:165` S2、`:181` R9-1“5 s 截图看不到光标”）；④ `AgentCursorWindow` 未调 `SetWindowDisplayAffinity`（需明确截图排除语义），槽位初始偏移 `:117-118` 未乘 DPI scale；⑤ 95/120 ms 固定预滑行等待短于 C# 0.17 s 滑行时长（GlideDurationSec = 0.17，AgentCursorWindow.cs:25），光标仍未完全落位动作就已下发。
8. **落地建议优先级（详见 §6 表格）：** P0 先把 **type/key/drag 的 `route` 透传打通**（`native.js` 与 `engine.js` 传 `route:"background"`，Rust `auto` 不再无条件物理输入）、改 `brief_focus` 全局独占与用户键鼠让位、补齐 **Esc/双击 Esc 与物理鼠标全局接管钩子**（当前完全未实现）、修虚拟光标 3.5 s 超时与 early/native 事件；P1 再做“浏览器优先 CDP/Playwright（页面内 `Input.dispatchMouseEvent` 不动 OS 光标）+ 桌面动作批处理安全白名单 + 常驻帧缓存 + `steeringRevision` 过期动作取消”。

---

## 1. 先分清 4 个常被混为一谈的 OpenAI 产品/接口

| 名称 | 是什么 | 模型 / 工具形态 | 光标与鼠标机制 | 关键来源 URL |
|---|---|---|---|---|
| **CUA（Computer-Using Agent，2025‑01‑23）** | Operator 背后的模型研究：GPT‑4o 视觉 + 强化学习 | 截图作为图像输入 → CoT 推理 → 动作（点击/滚动/打字）→ 回截图；纯像素，不依赖 DOM/API | “uses a virtual mouse and keyboard to complete actions”；Operator 在云端 VM 浏览器里执行 | https://openai.com/index/computer-using-agent/ 、https://openai.com/index/operator-system-card/ |
| **API `computer` 工具（GA，当前）** | Responses API 结构化 computer use 工具 | `tools: [{type:"computer"}]`，模型回 `computer_call.actions[]`（9 类动作）；官方迁移表目标 `gpt-6.1-sol`，主指南示例也用到 `gpt-6.2-sol` / `gpt-6-astra` | 宿主自己实现 driver 执行动作并回截图；坐标相对所发截图，官方建议 `detail:"original"`、缩图 1440×900 / 1600×900 | https://developers.openai.com/api/docs/guides/tools-computer-use 、https://developers.openai.com/api/docs/guides/tools-computer-use-integration |
| **旧 API `computer_use_preview`** | 2025‑03‑11 发布的预览接口 | 每 `computer_call` 仅 1 个 `action`，必传 `display_width/display_height/environment` 与 `truncation:"auto"` | 同上 | https://developers.openai.com/api/docs/guides/tools-computer-use-integration （Migration 表）；模型页 https://developers.openai.com/api/docs/models/computer-use-preview （状态 Shut down） |
| **Codex / ChatGPT 内置 Computer Use（`@oai/sky`）** | ChatGPT 桌面 App 内“computer-use”插件与本地 helper（区别于 12 月新 Skydive 界面） | 10 个 JS 方法（`list_apps/get_app_state/click/type_text/press_key/scroll/drag/set_value/select_text/perform_secondary_action`），Windows 工具如 `get_window_state` + `window2` | macOS：AX 元素点击或 `CGEvent.postToPid` 向目标进程投递；Windows（逆向）：Rust helper `codex-computer-use.exe`，Windows Graphics Capture + D3D11 截图、UIA cache、键鼠最终 **SendInput**，带 `screenshotId`/bounds 缓存守卫 | https://www.echovic.com/blog/ai/chatgpt-computer-use-plugin-security-analysis/ （第三方静态逆向，非官方披露） |
| **Skydive（2026‑12‑14 macOS 发布，12‑18 上线 Windows）** | ChatGPT 桌面 App 内置的实时语音/视频 computer use 新界面 | 官方系统卡：“Skydive uses **GPT‑6.1 Terra** and is over 10x faster”；实时音频 token 流 + 全桌面实时视频流 + 增量动作/转向流 | 有自己的 cursor 视觉与屏幕叠加绘图/圈点/文字；官方明确“动鼠标或打字可暂停 Skydive，停下后 Skydive 可能重新接管指针（pointer）”；用户输入优先 | https://openai.com/index/meet-skydive/ 、https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows 、https://deploymentsafety.openai.com/gpt-6-1-terra/skydive |

> 注：第三方静态分析作者 echovic 分析的是 `@oai/sky@0.4.20` / ChatGPT.app 26.707 / Codex Computer Use.app 26.710（2026‑07 版本线）的 **Codex Computer Use**，不是 12 月 Skydive 的全栈二进制；下文凡引用其结论均标明“Codex helper 逆向”，绝不直接当成 Skydive 内部实现事实。

---

## 2. Skydive 为什么“点击速度快”

### 2.1 官方明确披露的 4 个提速杠杆

**来源：https://openai.com/index/meet-skydive/ （原文已抓取核对）**

1. **从“截图轮询”改为“全桌面实时视频持续输入”**
   - 原文：“In past iterations of computer use, models would operate in a loop of asking to take a screenshot, sending that screenshot to the model, then asking to take a new screenshot to see what happened after their actions. **Skydive instead sends a live video feed of the entire desktop so the model can see the screen continuously, including while actions are running.**”
   - 官方架构图对比：旧方案是串行的 `Request screenshot → Send screenshot → Action → New screenshot`；Skydive 是底部连续滚动的 `Live Video` + 连续 `Live Audio` 两条流，模型在其上方不断发出 `Action` 块（动作流与视频流并行，不再等“动作结束才允许看一眼”）。
2. **语音直接以 audio tokens 进模型，消除 ASR→文本→LLM 的序列化往返**
   - 原文：“When talking out loud to Skydive, your voice goes straight into the model as a stream of audio tokens.”
   - 官方帮助页补充：“Skydive can start working before you finish speaking.”（https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows ）——未说完话就能先启动第一步动作。我们仓库已有同思路原型 `src/agent/early.js`（语音 partial 文本出现“打开相册…”就先开 app，见 `early.js:1-8`），但它**只支持 `open` 前缀**（`early.js:12-13`），还没扩展到首个 UI 动作预执行。
3. **重做推理栈与模型-电脑连接器 + 双速度档解耦**
   - 原文：“We optimized our inference stack to stream real-time audio and images to the model as fast as possible, and we rebuilt the software that connects the model to your computer with an emphasis on speed and real-time control.”
   - **Model speed**（Default / Fastest）与 **Action speed**（Deliberate / Balanced 默认 / Fast）是**两个独立设置**。帮助页原文：“Action speed controls how quickly Skydive clicks and types. Choose Deliberate to slow it down or Fast to speed it up. … Changing Action speed doesn’t change Model speed.”（https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows ）
   - 成本/额度官方数据（同上两个 URL）：Pro 500 Default 25 小时/周 vs Fastest 2.7 小时/周（额度消耗约 **9.26×**）；按秒计费 credits 时 Default **50 credits/分钟**，Fastest 5 分钟 2,500 credits（即 **500 credits/分钟，10× Default**）。Pro 100 / Pro 200 均为 5 / 10 小时每周（Default）。
4. **安全审核也重构为“两级低延迟同步探测”，不再让重型推理监控拖慢每一步**
   - 来源：https://deploymentsafety.openai.com/gpt-6-1-terra/skydive §10.4.2（原文已抓取核对）：
     “We created new **first-tier probes** for each system, which were designed to run faster and more efficiently. The probes escalate flagged content or actions to a new **second tier reasoning system** … that operates at significantly lower latency. The safeguards **run synchronously** for all users at the speed of Skydive, so monitors can intervene before a potentially harmful response or action proceeds.”
   - 官方召回率表（Table 15）：新第一级 Auto-review 召回 **95.2%**、Cybersecurity 90.2%、Biological 90.3%、Misalignment 82.1%；第二级 Auto-review 98.8%、Misalignment 99.6%。即“轻量探针先快筛、只有可疑才升级到二级推理模型，且同步卡在动作执行前”，同时满足高速与拦截。
   - 产品侧用户确认同理（公告 + 集成菜谱 https://developers.openai.com/api/docs/guides/tools-computer-use-integration ）：公告原文 “It will also ask for your review and **pause for a few seconds** before taking certain actions, like sending a message or permanently deleting files.” API 菜谱原则 **“Confirm at the point of risk”**：“Don’t ask for confirmation before starting the task if safe progress is still possible.” 并且**预批准机制**：初始提示明确允许登录、上传、重命名/移动文件、接受第三方“are you sure”警告等场景可不二次确认（见菜谱 Pre-approval 表）。

### 2.2 官方速度数字 vs 第三方读数（必须分开引用）

| 指标 | 数值 | 口径与证据级别 | 来源 URL |
|---|---|---|---|
| 看新信息 → 点击的响应时延 | **Default 快 17×；Fastest 快 26×** | 官方对比同一模型 GPT‑6.1 Terra（旧 ChatGPT computer use Fast 档），官方定义测试为“how quickly the model can see new information and click based on what it sees” | https://openai.com/index/meet-skydive/ |
| 总体速度宣传 | **over 10× faster** | 官方首页口径 | 同上 |
| OSWorld 2.1 每任务耗时 | **约 11 分钟 → 约 2 分钟（over 5× faster）**；人类中位 1.6 小时 | 官方实测；准确率官方仅写 “While accuracy was similar …”，未给精确通过率 | 同上（评测站 https://osworld-v2.xlang.ai/ ） |
| 单次点击测试绝对 ms（媒体转读发布视频末帧） | 旧 ChatGPT CU 4,656 ms → Default 276 ms → Fastest 178 ms（倍数 4656/276≈16.9×、4656/178≈26.2×，与官方 17×/26× 吻合） | **第三方媒体对发布视频末帧的读数**，非官方正文表格，作为直观量级参考 | https://zharf.ai/en/blog/openai-skydive-chatgpt-computer-use-gpt-6-1-terra |
| 模型层 grounding 精度 | ScreenSpot-Pro（no tools）**92.7%**（GPT‑6 Astra）vs 76.9%（GPT‑5.6 Sol）；OSWorld 2.0 72.6%（约 40 分钟/任务）vs 65.7%（约 75 分钟） | 官方模型发布页（注意这是 GPT‑6 Astra，不是 Skydive 运行时的 Terra） | https://openai.com/index/gpt-6-astra/ |
| Fast mode API 加速 | `gpt-6-astra` API Fast mode 最高 **2×** 处理速度，价格 **2×** | 官方模型页 | https://openai.com/index/gpt-6-astra/ |
| 实时流低延迟传输协议 | WebRTC / LiveKit、H.264、全双工数据通道、`displayGeneration`/`steeringRevision`/时间戳 | **第三方对 Skydive macOS 客户端字符串/符号的静态分析 + 社区架构分析**；官方未公布编码与帧率数字 | https://github.com/Valen-Team/open-skydive/blob/main/docs/observations.md 、https://zharf.ai/en/blog/openai-skydive-chatgpt-computer-use-gpt-6-1-terra |

### 2.3 延迟拆解：为什么单次点击能从 ~4.6 s 压到 ~0.18–0.28 s，而整任务只快 ~5×

下表中“机制归因”基于官方架构描述推导；具体 ms 区间中**已标出处**的是引用值，其余为工程经验预算（标注“估算”），供我们立项测量基线用：

| 阶段 | 传统截图往返循环 | Skydive 式实时架构 | 我们现状（仓库证据 / 估算） |
|---|---|---|---|
| 1. 截图与编码 | 模型先发 tool call 要截图 → 截图 → PNG 编码（全帧几 MB） | 后台持续桌面捕获与流编码（客户端常驻流，不需要模型开口要图）；第三方静态分析称 H.264 流（编码开销摊到连续帧间预测） | Rust 截图 + Node `scalePng` PNG 重编码（`src/agent/shots.js:21-22` Windows 分支直接走 `scalePng` PNG，未像 macOS 那样压 JPEG Q75） |
| 2. 图像进上下文 | 全图 PNG Base64 作为新 user/tool message 上传，模型做全量图像 token prefill（1440×900 约 **1,566** 计费 tokens，见 §4.2） | 视频帧持续推入模型会话（增量帧/流式 prefill），无需每次新建消息往返；第三方称帧带捕获时间戳做迟到帧丢弃 | 每次新请求或工具结果携带整张图；历史截图裁剪策略 `src/agent/loop.js:130-132` `pruneImageHistory(..., 3)` |
| 3. 模型决策与输出 | 等完整 CoT + 完整 JSON 工具参数生成完才返回 | 官方代码示例推荐 `reasoning: { effort: "low" }`（https://developers.openai.com/api/docs/guides/tools-computer-use ）；动作参数增量流出（第三方称 `begin/delta/ready` 分块流式动作） | `src/agent/loop.js:178` 的 `onToolCall` 会在模型流式输出单个 tool call 完成时**立即派发执行**，同 app 内排队、不同 app 并行（`loop.js:166-186`）——这一点我们方向已经是对的！但新用户输入或新动作到来时，`skipState` 只跳过 post-state（`loop.js:182` + `src/engine.js:266-268`），**并没有取消已排队未执行的旧 tool call 动作本身**。 |
| 4. 本地派发与焦点准备 | JS → native helper IPC → 前置激活/焦点 | 本地常驻连接器常驻句柄与窗口缓存（Codex 逆向：长驻 helper stdin/stdout 或 Unix Socket JSON-RPC，AX Tree 缓存 + revision） | **最大自伤点**：`run-tools.js:139-140` `await this.focusApp(...)` → `focusSession("begin"/"touch")` → Rust `bring_to_front`（`AttachThreadInput`/`SetForegroundWindow`/`SwitchToThisWindow`），外加 `engine.js:109` 点击前 `await on("click",...)` 里 `resolveStep` 再算一次屏幕点。 |
| 5. 输入执行本身 | 移动全局光标 + SendInput + sleep + 截图校验 | 动作执行与光标视觉叠加解耦；Codex macOS 走 `CGEvent.postToPid` 定向投递不动全局鼠标，Windows Codex helper 逆向为 SendInput + 用户输入监听守卫 | `route=auto` → `physical_click`；`route=background` 遇 Chromium → `brief_focus`（60+50+20=130 ms 固定 sleep + 独占 GATE + 全局光标瞬移）。 |
| 6. 等待 App 渲染与自校正 | 模型再发“截屏”请求，整轮循环重走一遍 | 视频流在动作执行期间持续输入模型，模型边做边看画面变化；官方菜谱建议“After a short group of actions, return another screenshot”而非每原子步都截 | 官方限制原文：Skydive 仍需等 app/网站响应（https://openai.com/index/meet-skydive/ #limitations）。慢加载、页面卡死对 Skydive 同样存在。 |

**为什么 Anthropic 也在官方博客里点破这个瓶颈？** Anthropic 早期 Computer Use 复盘（https://www.anthropic.com/engineering/developing-computer-use ）原文：“The ‘flipbook’ nature of Claude’s view of the screen—taking screenshots and piecing them together, rather than observing a more granular video stream—means that it can miss short-lived actions or notifications.” —— 翻页书式截图既慢又漏瞬时弹窗/提示，这是全行业转向流式观测的共同原因。

**反面教材（我们仓库自己的实测教训）**：`src/agent/realtime.js:12-19` 注释记录了对 Gemini Live 的实测——`realtimeInput` 视频帧与 client content **无序**，且在工具调用等待期间到达的视频帧会被 Live **忽略**，代码词识别率仅 3/10；改成工具响应后紧跟一个内联最新帧的 user turn 才升到 9/10。这说明：**普通多模态 LLM API 配定时推帧 ≠ Skydive**。Skydive 是模型训练与推理栈原生支持“音视频流 + 交错动作流”的一体化接口；如果底层接的还是普通截图型 Responses/Chat Completions 模型，我们应该走 **“常驻会话（WebSocket / previous_response_id）+ 动作批处理 + 流式 tool call 即时派发 + 变化触发截图（非固定 1fps 盲推）+ 时间戳绑定”**，不要把 Gemini Live 那套无序 `realtimeInput` 当成默认链路（仓库 `video.js` 默认 1 fps、`maxWidth=1024`，`video.js:13-14`）。

---

## 3. Skydive / OpenAI 怎么做到“点击精准”

### 3.1 模型层：SL 学“手眼坐标”，RL 学“错了会改”

- **CUA 训练范式**（https://openai.com/index/computer-using-agent/ 与 https://openai.com/index/operator-system-card/ ）：
  - 原文（System Card）：“**Supervised learning** teaches the model the base level of perception and input control needed to read computer screens and accurately click on user interface elements. **Reinforcement learning** then gives the model important, higher-level capabilities such as reasoning, error correction, and the ability to adapt to unexpected events.”
  - 像素通用接口：“CUA processes raw pixel data to understand what’s happening on the screen and uses a virtual mouse and keyboard to complete actions.” 不绑 DOM/应用 API，因此能操作长尾桌面软件。
- **自校正的代价是回合数**：CUA 2025 官方自陈局限——文本编辑容易累积错误、陌生 UI 试错多、文本编辑操作点击不准（https://openai.com/index/computer-using-agent/ Evaluations 段原文：“CUA is not precise at text editing. It often makes lots of mistakes…”）。因此“点得准”还必须靠**执行后验证**兜底，而不是盲目多批几步。OpenAI 当前主指南对此也转向 CodeAct：让模型用 `pyautogui`/`Playwright` 写循环并自检（“Inspect the screen with `display(pyautogui.screenshot())` before acting. Use screenshot coordinates and check the screen after a short group of actions.”，https://developers.openai.com/api/docs/guides/tools-computer-use ）。

### 3.2 截图分辨率与视觉 token 预算（官方硬参数，可直接照搬）

来源：
- 集成菜谱：https://developers.openai.com/api/docs/guides/tools-computer-use-integration （原文已抓取核对）
- 视觉指南：https://developers.openai.com/api/docs/guides/images-vision （原文已抓取核对，含 patch 公式与模型上限表）

官方原文关键句：
- “For Computer use, prefer `detail: "original"` on screenshot inputs to preserve resolution and improve click accuracy. … **Avoid using `high` or `low` image detail for computer use tasks.**”
- “When scaling down, we observe strong performance with **1440 × 900 and 1600 × 900** desktop resolutions.”
- “For patch-based image inputs, the API rejects screenshots that still exceed the **30,000-patch limit** after resizing. **It does not resize them to fit that limit.** If `detail: "original"` uses too many tokens or exceeds the limit, scale down the image before sending it to the API, and make sure you remap model-generated coordinates from the scaled image’s coordinate space to the original image’s coordinate space.”

Patch 计费/限制官方公式（`gpt-6-astra` / `gpt-5.6-terra` / `gpt-5.6-sol` 均为 32×32 patch、multiplier **1.2**）：
- `patch_count = ceil(width/32) × ceil(height/32)`
- 计费 tokens = `ceil(patch_count × 1.2)`（在未触发 resize budget 缩图时）。
- `gpt-6-astra`：`high` 上限 **2,500 patches**（且单维度最大 65,535 px）；`original`/`auto` 不按 2,500 缩图，但超 **30,000 patches** 直接拒请求。

按 32 px patch + 1.2× 精确算出的常用分辨率预算：

| 发送给模型的图像尺寸 | 32px patch 数 `ceil(W/32)×ceil(H/32)` | 计费视觉 tokens（×1.2 向上取整） | 在 4K 原图上的单像素物理尺寸 / 误差量级 | 官方定位 |
|---|---|---|---|---|
| 1280 × 720 | 40 × 23 = **920** | **1,104** | 3840/1280 = 3.0 倍，模型 1px 误差 = 3 物理像素 | Playwright 官方示例视口（`1280×720`） |
| **1440 × 900** | 45 × 29 = **1,305** | **1,566** | 3840/1440 = 2.67 倍 | **官方点名强表现缩图甜点**；CodeAct 示例 viewport |
| **1600 × 900** | 50 × 29 = **1,450** | **1,740** | 2.4 倍 | **官方点名强表现缩图甜点** |
| 1920 × 1080 | 60 × 34 = **2,040** | **2,448** | 2 倍 | 处于 2,500 patch 预算内（若用 `high`） |
| 3840 × 2160（原生 4K 不缩） | 120 × 68 = **8,160** | **9,792**（`detail:"high"` 会被预算缩到约 1,996 patches / 1,996 图块上限） | 1 倍，但 token 是 1440×900 的 **6.26 倍** | 成本高、prefill 慢；且 `original` 对小按钮虽然像素足但贵 |

> 注意：30,000 patch 是拒请求硬上限，但模型内部 `original` 还有像素维度/resize budget 规则（如 `gpt-5.5` `original` 10,000 patches / 6000 px；`gpt-5.4` `original` 10,000 patches / 6000 px）。**工程上绝不能把 4K 原图直接丢给模型让它猜像素再自己换算**——先在本地把图缩到 1440×900（16:10）或 1600×900，把这张图的字节与尺寸绑定到 `tokenId/captureId`，模型坐标就严格在这张图坐标系里解释。OpenAI 视觉指南也明确提醒：“Images and resizing: the model … sometimes processes an image after resizing. If you need coordinates, make sure the image dimensions match the coordinate space you expect.”（同页，用 `detail:"original"` 或预缩到目标尺寸避免不可控服务端缩放）。

### 3.3 GA `computer` 工具动作空间与防半包执行

来源：https://developers.openai.com/api/docs/guides/tools-computer-use （原文已抓取核对）

- 请求工具：`tools: [{ type: "computer" }]`，声明不需要再传 `display_width`（GA 去掉了 preview 的 `display_width/display_height/environment`，由宿主保持“模型看到的图 = 执行环境坐标系”一致）。
- 返回：`computer_call`，带 `call_id` 和**有序 `actions` 数组**；只有 `status: "completed"` 才代表模型已完整生成该 call。官方原话：“A call’s `status: "completed"` means the model has finished generating that call; your application still needs to execute it.”
- 动作集（9 种）：`click`, `double_click`, `drag`, `move`, `scroll`, `keypress`, `type`, `wait`, `screenshot`。
  - 首次调用可能只有 `{type:"screenshot"}`（模型先要一张初始图，此时不要做任何输入改动）。
  - `click` 支持可选 `keys` 修饰键数组（如 Ctrl+click 新标签打开）。官方集成菜谱原话：“When `keys` is present on `click`, `double_click`, `drag`, `move`, or `scroll`, **hold those modifiers throughout the mouse action, then release them before continuing to the next action**.”（释放修饰键用 `try/finally` 保证异常时也释放——对应我们 Rust `native-win/src/input/foreground.rs:229-230` 已有的 `super::send::modifiers_up()` 防御思路）。
  - `drag` 参数 `path` 可以是 `[x,y]` 点对或 `{x,y}` 对象，执行器需归一化（官方菜谱有 `normalizeDragPath`）。
- 执行顺序与截图返回：“Execute permitted actions in order, then capture the updated screen.” 回传 `computer_call_output`（匹配 `call_id`）→ `type:"computer_screenshot"`, `detail:"original"`，会话续接用 `previous_response_id`。
- 安全字段：`pending_safety_checks`（存在时先走确认回调，样例代码默认遇未处理安全检查即停）与安全四原则（隔离环境、屏幕文本视为不可信、后果性动作用户确认、步数/时间/成本上限与结果核验）。

### 3.4 元素索引与快照一致性守卫（Codex `@oai/sky` 逆向 + OpenAI BrowserToolset 官方机制）

这部分能直接解释“模型点准了坐标，为什么还是点错按钮”——**因为页面已经变了（异步刷新、弹窗出现、列表滚动），坐标/索引属于旧快照**。

1. **官方 `BrowserToolset`（Playwright driver）机制**：模型调用 `read_page` 拿 `{version, text, elements:[{ref, role, label}], omitted}`，随后用 `click({target: "save"})` / `type({target:"name", text})` 通过元素 `ref`（如 `#save` locator）点击，而不是裸 `(x,y)`。官方示例 driver 在 `allowed()` 里**执行前重新核验元素仍然允许**，注释原文：“The page may have changed after approval, so bind the click again.”（来源：https://developers.openai.com/api/docs/guides/tools-computer-use 中 `BadgeForm` / `ComputerToolset` 示例）。
2. **Codex `@oai/sky` 元素索引与缓存守卫（第三方静态逆向 https://www.echovic.com/blog/ai/chatgpt-computer-use-plugin-security-analysis/ ，作者按“直接确认/推断”分级）**：
   - macOS 树裁剪：`childrenPreferringVisible`（子节点超阈值优先只留可见子元素）、按屏幕位置选可见子集、`AXTruncationDescriptor` 记录裁剪区间；URL 过长 `shortenURLsIfNeeded`。
   - **`element_index` 是树修订 lineage 内的短期 ID**：`UIElementTreeRevision` 维护 `lineageID`/`previousRevision`/`changes`，树 diff 时继承旧 ID；动作前经 `RefetchableSkyshotAXTree` 监听 `layoutChanged` / `destroyedElements`，失效则在最新树里找“等价元素”，**只有新旧候选都唯一时才替换成功；找不到或有歧义就报错让模型重新 `get_app_state`，绝不瞎猜一个坐标**。
   - 截图按需附带：`screenshotNeededForContext` 由分类器判断 AX 文本是否已足够，避免每次都给图（省 token 省 prefill）。
   - Windows helper 快照缓存（`get_window_state`）：生成 `snapshotRevision` / `accessibilityRevision` 与每张图的 `screenshotId`，缓存 `{app, process, root/input HWND, bounds, AX snapshot}`。坐标点/拖/滚携带 `screenshotId` 时，helper 按序检查：① 窗口是否仍对应缓存 app/进程/HWND；② 当前 `bounds` 是否与捕获时一致；③ `screenshotId` 是否在缓存内；④ **上次快照之后是否检测到用户输入**（`lastCaptureInvalidationReason`）。任一失败都要求先 `get_window_state`，**绝不把旧坐标甩到新窗口布局上**。
   - 用户介入：guarded input 前后监听目标窗真实输入并重核 foreground 与 bounds；普通用户输入 → 本次动作作废并要求重观察；物理 Esc → helper 以退出码 130 退出并写磁盘 interrupt 标记，同一 turn 后续请求直接拒。
   - 点击策略双轨：元素点击走 refetch ID → 定位/滚动元素 → `UIElementProtocol.click`（受 `computerUseAlwaysSimulateClick` flag 影响选择 AX click 或合成 click）；坐标点击在 macOS 走 `SynthesizedEvent.mouseEvent` / `CGEvent` **postToPid 向目标进程投递**，不走全局 HID（作者未发现 IOHID 依赖）；`set_value` 走 AX 写值失败再模拟键盘；`type_text` 中文/长文本在 Linux 实现为临时剪贴板粘贴后恢复原剪贴板（比逐字敲键快且准，Windows 同理可用剪贴板粘贴 + 备份恢复原剪贴板文本）。

### 3.5 Skydive 专有协议/时间戳线索（第三方静态字符串分析）

来源：
- Valen‑Team `docs/observations.md`：https://github.com/Valen-Team/open-skydive/blob/main/docs/observations.md
- Zharf 对 Folkbench / 客户端遥测字符串的整理：https://zharf.ai/en/blog/openai-skydive-chatgpt-computer-use-gpt-6-1-terra （其原始发布视频对照来源为官方 Meet Skydive）

从 Skydive 二进制字符串能直接看到、且对我们设计协议最有价值的字段名：
- `AppEventQueues.Action` 事件包字段：`update`, `observation`, `steering`, `stopGate`, `receivedAt`。
- 动作生命周期状态：`begin` / `delta` / `ready` / `cancelled`（模型增量产出动作时客户端先收到 `begin`/`delta`，此时可以让虚拟光标**提前开始朝目标移动/画圈**，到 `ready` 且通过校验后才真正下发输入！）。
- 代际与转向版本：`displayGeneration`（屏幕画面代际）、`steeringRevision`（用户中途改主意/语音插话的转向版本号）——**执行动作前比对：若当前 `steeringRevision` 已大于动作生成时的版本，直接丢弃或转为 `cancelled`**。这正好补上我们 `src/agent/loop.js:182` 只跳过后续 state 收集、不取消旧 tool call 执行的缺陷。
- 时延分阶段打点：`captureToReady`（画面捕获→模型/连接器就绪）、`readyToStart`（就绪→动作开始执行）、`execution`（动作执行时长）与 `FrameTelemetry` 捕获时间戳；`PhysicalInputMonitor`（监听物理输入）、`HeldInputRelease`（中断时释放所有按住未松的键/鼠标）、`LiveTyping`（`sentBytes` 追踪已发字节数，用户打断时只回滚/停止剩余未发字节而非重发整串导致文字重复）与 `DesktopDrawingOverlay`（桌面叠加绘图）。

> 边界声明：以上 Skydive 字段名来自第三方对客户端二进制的静态符号/字符串提取，证明了客户端存在这些模块与字段结构，**但服务端模型如何精确生成/消费它们未公开**。

---

## 4. 可直接照搬的参数与算法总表（面向 C# WinUI 3 + Node + Rust native-win）

| 参数 / 算法 | 可直接照搬的建议值与公式 | 作用与边界条件 | 来源（官方 / 第三方 / 本地） |
|---|---|---|---|
| 模型截图 `detail` | `"original"`（绝不用 `"high"` / `"low"`） | `detail:"original"` 仍需本地预缩到官方甜点尺寸，否则 token 大或撞 30,000 patch 拒请求 | 官方：https://developers.openai.com/api/docs/guides/tools-computer-use-integration 、https://developers.openai.com/api/docs/guides/images-vision |
| 发送给视觉模型的桌面截图尺寸 | 首选 **1440×900**（16:10 桌面）或 **1600×900**（16:9 桌面保持比例变体）；模型像素坐标空间必须等于发送图像实际像素 | 1440×900 = 1,305 patches ≈ 1,566 tokens；1600×900 = 1,450 patches ≈ 1,740 tokens；本地预缩，不让服务端偷偷缩 | 官方菜谱（1440×900 / 1600×900）；patch 公式来自 images-vision |
| 发送前像素上限自检 | `assert ceil(W/32)*ceil(H/32) <= 30000`（硬拒线）；走 `high` 时预算 **≤ 2,500 patches** | 防 400 错误直接中断 run；超限先按比例缩小再发 | 官方 images-vision |
| 模型坐标 → 物理屏幕坐标三级换算 | `img_x ∈ [0, sentW]`, `img_y ∈ [0, sentH]`（origin 左上角）<br>1) 截图像素（未缩窗前源图像素）：`srcX = round(img_x * srcW / sentW)`, `srcY = round(img_y * srcH / sentH)`<br>2) 窗口屏幕物理点：`screenX = frameLeft + round(srcX * framePhysW / srcW)`, `screenY = frameTop + round(srcY * framePhysH / srcH)`（若 `frame` 已是物理像素则直接用源图尺寸比例）<br>3) 多屏/DPI：全程物理像素，Rust helper 与 C# 分层窗都声明 PerMonitorV2 DPI aware | 严禁跨步骤复用可变全局 `lastSize`；必须绑定 `captureId/tokenId`（我们 `native.js:166-173` 已有 `#tokenBinding`，应所有动作强制走它） | 官方 cookbook “remap model-generated coordinates from the scaled image’s coordinate space to the original image’s coordinate space”；本地 `native.js:166-173` |
| DWM 窗口框裁剪修正（Windows 特有） | 捕获若用 `PrintWindow`/WGC 含不可见边框，记录 `captureLeft/Top` 与 `DwmGetWindowAttribute(DWMWA_EXTENDED_FRAME_BOUNDS)` 偏移；`WM_MOUSE`/`PostMessage` 转 client 坐标用 `ScreenToClient(targetHwnd, &pt)`（目标子 HWND，不是只转顶层） | 防 Win10/11 窗口左边界 7px 隐形边框导致点击左偏、XAML 标题栏偏移 | 本地已用 `ScreenToClient`：`native-win/src/input/surface.rs:58-61,71-74` |
| 动作批处理（API `computer` / 自有 planner） | **安全键盘批次 ≤ 6**（`type` + 非破坏性 `key`）；**点击类默认 ≤ 2 个连续已定位目标**且每个点必须先解析成稳定目标（`element ref` 或 `mark` + 非破坏性），执行前整批预校验（同 HWND、控件仍存在且 enabled/visible、bounds 未变），**遇到第一个失败或弹窗立即停批并回截图** | 绝不盲批裸 `(x,y)` 坐标链；删除/发送/提交等后果动作永远单独执行并卡确认 | 官方 GA `actions[]` 顺序执行（https://developers.openai.com/api/docs/guides/tools-computer-use ）；我们 `src/agent/pacing.js:5-6` 已有 6/2 上限但 `batchBlockReason` 第 39 行把所有非键盘步骤都拒了，需放开“已定位 mark/element 的安全左键点击” |
| 元素点击优先级阶梯（快 + 准 + 不动用户鼠标） | ① 浏览器目标：CDP `DOM`/`Runtime` 定位 `ref` + Playwright `locator.click()` 或 `Input.dispatchMouseEvent`（不动 OS 鼠标）<br>② 桌面语义元素：UIA `BoundingRectangle` 中心点命中校验后优先非焦点动作（XAML/Win32 MSAA `accSelect`/`accDoDefaultAction`、`ValuePattern.SetValue` 等需逐个验证是否抢焦）<br>③ 窗口消息通道：`PostMessage` `WM_MOUSEMOVE`+`WM_LBUTTONDOWN/UP`（`WM_MOUSEMOVE` 客户坐标 + `lParam = (y<<16)\|(x&0xffff)`，修饰键状态 `wParam`）给目标子 HWND<br>④ 以上失败才降级 `brief_focus`（且仅在用户未在键鼠活跃时执行；两次 `GetLastInputInfo` 比较） | 注意本仓库实测：UIA `InvokePattern` 在部分控件会带前台焦点（见 `native-win/src/input/msaa.rs:1-3` 注释与 `docs/windows-input-spike.md`），所以 UIA Invoke 不能盲目标榜“永不抢焦点”；MSAA 与 PostMessage 才是不动鼠标的可靠层；Chromium `PostMessage` 通常被忽略 | 本地代码事实：`input/mod.rs:107-125`、`msaa.rs:1-3`、`brief_focus.rs`；OpenAI BrowserToolset ref 机制 |
| 元素索引有效期与重定位 | `elementId` 绑定 `{hwnd, pid, snapshotRevision, accessibilityRevision, bounds, role, nameHash}`；动作前快速核验：句柄有效 + bounds 差 ≤ 2px + 同位置 hit-test 角色/名称哈希一致；不一致则在最新 AX/UIA 缓存按 `(role, name, bbox IoU>0.7)` 找唯一匹配，唯一才执行，否则返回 `stale_element, reobserve` | 完全对应 Codex `element_index` + `UIElementTreeRevision` + 等价元素唯一替换逻辑；成本 < 1ms 本地校验，省掉一次大模型往返 | 第三方 Codex 逆向：https://www.echovic.com/blog/ai/chatgpt-computer-use-plugin-security-analysis/ |
| 坐标点击快照守卫 | 动作参数强制携带 `captureId/screenshotId`；helper 校验：① HWND/pid 匹配；② 窗口 bounds 未变（移动超过 4px 拒绝）；③ `captureId` 在该窗口最近 2 帧缓存内且年龄 < **2,000 ms**（慢页放宽至 5 s）；④ 捕获后目标窗口无遮挡突变；⑤ `steeringRevision` 未递增 | 过期返回结构化错误 `stale_capture`（Node 端自动本地补一张新帧喂给下一轮，不让模型空转重试） | Codex Windows `screenshotId` 缓存守卫（同上 URL）；Skydive `displayGeneration`（Valen 静态分析） |
| 用户物理输入优先与打断（“我干我的”） | 后台通道（CDP/MSAA/PostMessage）**默认不响应用户的普通鼠标移动而暂停**（因为我们根本不碰全局鼠标，用户爱怎么用怎么用）；只有用户物理鼠标点击落在**同一目标 HWND 且与该动作目标矩形重叠**，或用户按 **Esc / 双击 Esc（1 s 内）/ Stop** 时，才暂停/终止 agent 该动作。<br>对唯一必须物理输入的动作：执行前检查 `GetLastInputInfo` 最近 **500 ms** 内有用户键鼠输入则延迟/排队，绝不抢。中断时立即执行 `modifiers_up` + 鼠标 up（对应 Skydive `HeldInputRelease`） | OpenAI 官方是“动鼠标/打字可暂停 Skydive，停下后它再接管指针”（官方帮助页）；用户明确要求“互不影响”，所以我们后台模式要比官方更进一步：普通物理鼠标活动不打断后台任务 | 官方 https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows ；Skydive 字符串 `PhysicalInputMonitor`/`HeldInputRelease`（https://zharf.ai/en/blog/openai-skydive-chatgpt-computer-use-gpt-6-1-terra ） |
| 安全审核分层（不降速） | 第 0 层本地确定性规则（<1 ms）：目标 app/URL 策略表（allow/deny，参考 Codex URL policy fail-closed 思路）、高危动作黑名单（删除/支付/发送/改权限/UAC）、参数大小校验；<br>第 1 层轻量分类器/小模型（目标 <100 ms）：只对命中规则边界或非白名单的新动作同步调用；<br>第 2 层确认：只在风险点确认（发送/删除前停数秒可取消，已获用户明确预批准的类别跳过） | 对应 Skydive 两级同步探针 + API “Confirm at the point of risk” / 预批准表；不要把 LLM 安全审查放进每一个安全 click 的热路径 | 官方系统卡 §10.4.2 https://deploymentsafety.openai.com/gpt-6-1-terra/skydive ；官方集成菜谱 https://developers.openai.com/api/docs/guides/tools-computer-use-integration |
| 动作增量事件与虚拟光标预移动 | Node 在模型流式 tool call 参数已解析出 `x,y`（或元素定位完成）但整批尚未执行时，立即发 `cursor` 事件 `{kind:"approach", runId, agentId, pointScreenPx:[x,y], steeringRevision, actionSeq}`；动作实际下发前发 `{kind:"press"}`，结束后发 `{kind:"done"|"cancelled"}` | C# 端 16 ms 定时器插值移动虚拟光标（已有 `AgentCursorWindow.cs` 的 `UpdateLayeredWindow` 机制），在 `approach` 阶段提前走 150–250 ms 路径，动作执行时用户看到光标正好落在按钮上再按下缩放/涟漪——视觉先于/同步于动作，而非事后追赶 | Skydive 增量动作 `begin/delta/ready`（Valen 静态分析 https://github.com/Valen-Team/open-skydive/blob/main/docs/observations.md ）+ 本地 `AgentCursorWindow.cs:164-180` |
| 视觉光标样式参数（适配冰蓝/紫蓝玻璃花瓣 + 深海军蓝圆角三角指针） | 指针本体：深海军蓝渐变 `#22336A → #060B20`、1 px 冰蓝白描边、外发光 `#9FB8FF`；尺寸约 **24×24 DIP**（物理像素乘 `MonitorDpi/96`）；移动 `easeOutCubic` 或 `easeInOutCubic`，时长 `t = clamp(0.14 + 0.0009*d_px, 0.16, 0.36) s`；点击前悬停停顿 **40 ms**、按下 `scale=0.90`（70 ms）、松开回弹；点击涟漪从半径 **12 DIP → 30 DIP**，时长 **320 ms**，透明度 `0.55 → 0`；名牌（目标 label）在指针右上方偏移 `(18, 10) DIP`、圆角胶囊、最大 24 字截断；空闲 **6 s** 后淡出 | 用现有分层 Win32 `UpdateLayeredWindow` 离屏预渲染 1×/0.92× 两张位图，移动只调 `SetWindowPos(SWP_NOSIZE|SWP_NOACTIVATE)`，按下/涟漪用轻量预烘焙帧序列切换，绝不用 33ms 全屏截图放大 | 本地渲染结构：`AgentCursorWindow.cs:17-25,164-211`；视觉 token 细化见 lane8 报告 |
| 虚拟光标与用户鼠标空间共存 | 虚拟光标窗口保持 `WS_EX_TRANSPARENT`（点击穿透）+ `WS_EX_NOACTIVATE`（不抢激活），因它只画在自己的分层窗口上，物理鼠标怎么移动都不会被挡、被抢；需要改善的是**空闲 3.5 s 销毁**（改为运行期间保留、run 结束再按 1.8 s 淡出）以及**多光标按稳定 `agent_id` 分配槽位**（避免非本 run 的 `mcp:` 事件抢占同一槽位闪烁） | 用户物理光标与 AI 视觉光标天然解耦；稳定可见靠的是保活策略而非隐藏策略 | 本地核实：`CursorCompanion.cs:19-29`（按 id 索引，无邻域隐藏）、`HudWindow.Wire.cs:11,22`（3.5 s 空闲 / 1.8 s 结束隐藏）、`AgentCursorWindow.cs:103` |
| 持续观测策略（对非实时模型） | 对普通 Chat Completions/Responses 视觉模型：**不做 1 fps 盲推视频**，改为“动作批后捕获 + 屏幕局部 diff 阈值（变化像素 > 1.5% 或等待目标条件满足）触发回图”；若本地帧流常驻（WGC 持续抓帧，只保留最新帧与捕获时间戳），模型发 `screenshot` 或动作批结束时**零等待取最新已编码帧**，省去临时截图+编码 RTT | 把“截图 RTT”从请求关键路径上拿掉（即使模型不是原生视频模型也能吃到 30–50% 感知延迟收益）；帧必须带 `capturedAt` 防止拿到渲染前旧帧 | 官方旧循环瓶颈（meet-skydive）；本地 `video.js:13-14` 1fps 默认与 `realtime.js:12-19` 无序教训 |

---

## 5. 坐标反算与防漂移参考伪代码（Node / C# 通用）

```js
// 绑定到“模型实际看到的那张图”的唯一 token，永不回退到可变 lastSize
function mapModelPointToScreen({ mx, my }, token) {
  // token: { sentW, sentH, sourceW, sourceH, framePhysW, framePhysH, frameLeft, frameTop, captureId, steeringRevision }
  if (!token || token.expired) throw Object.assign(new Error("stale_capture"), { code: "stale_capture" });
  const ix = Math.min(token.sentW - 1, Math.max(0, mx)); // 模型坐标基于发送图像左上角
  const iy = Math.min(token.sentH - 1, Math.max(0, my));
  // 若模型输出 0..1000 归一化：先 mx_px = mx/1000*sentW（项目已有 shots.js toFrame 做这件事）
  const srcX = Math.round(ix * token.sourceW / token.sentW);
  const srcY = Math.round(iy * token.sourceH / token.sentH);
  const screenX = token.frameLeft + Math.round(srcX * token.framePhysW / token.sourceW);
  const screenY = token.frameTop  + Math.round(srcY * token.framePhysH / token.sourceH);
  return { screenX, screenY, captureId: token.captureId };
}
```

- 项目现状对照：`src/vision/coords.js` 与 `src/agent/shots.js` 已经做了 0–1000 → full frame 的换算；23:03 后 `engine.js:117` 普通 click 与 `run-tools.js:218,240-241` 的 mark 点击均已传 `captureId`/`size`/`token`（或标记坐标已换算为屏幕坐标）并接 `native.js:195` 的 `#tokenBinding`。剩余缺口是 `mark` 坐标换算依赖 `token.marks` 里 `center`/`bbox` 与 `contentWidth/cropOrigin` 的比例计算（`run-tools.js:230-233`），需确保 Rust 返回的 `bbox` 与源帧原点一致（`gaps.md:233-234` 记录过 `bbox_content` 未减窗口原点导致框偏移的缺陷 R13-5/R13-6）。

---

## 6. 仓库 Windows 现状逐点诊断与最小改动落地方案（精确到文件 + 函数 + 行号）

> **快照更新说明（23:20 复核）**：下表已更新到 23:03 并行改造后的最新磁盘状态；`native-win/` 侧（`router_input.rs` 13:46、`brief_focus.rs` 12-23）未随 Node 改动更新。

### 6.1 为什么用户感觉“页面卡死无法点击、鼠标被抢、看不到虚拟鼠标”（最终快照版）

| 现象 | 根因（文件:行号 + 函数） | 当前代码实际做了什么 |
|---|---|---|
| **type / key / drag 直接动全局鼠标抢前台（最隐蔽的主因）** | `src/executor/native.js:217,219,220`（不传 `route`）+ `src/engine.js:121-123`（type/key 不传 route）+ `native-win/src/win/router_input.rs:77,98,108`（`unwrap_or("auto")`） | Node 只有 `click` 在 23:03 后默认了 `route="background"`；`type` 到 Rust `:98` 得 `"auto"` 走 `:103-104` `ensure_for_click` + `physical_type`；`key` 得 `"auto"` 走 `:111` `physical_key`；`drag` 得 `"auto"` 走 `:83` `physical_drag`。用户边干活边说话让 agent 打字，全局光标和键盘焦点立刻被 agent 抢走。 |
| **带修饰键/菜单选项的 click 与所有 `auto` 回退走物理** | `src/engine.js:116`（有 `modifiers`/`option` 就设 `"auto"`）+ `native-win/src/win/router_input.rs:51,54,158,164` | Rust `route` 缺省 `"auto"`；`persistent` 对 `auto/physical/uia` 为 true（失败也不恢复前台）；click `match route` 只匹配 `"background"`、`"uia"`，`_` 全落 `physical_click` → `foreground::ensure_for_click` → `SetCursorPos` + `SendInput`。 |
| **点击与键盘的分支不一致导致“点得动但输不进/快捷键乱跳”** | `native-win/src/win/router_input.rs:143-159` + `input/mod.rs:114-122,178-204` | 左键 click 走 background（PostMessage/MSAA），但紧接着的 Ctrl+A / Enter / 输入中文（带 `\n`）却走 physical 或 XAML 报 `needs-focus`；焦点上下文与前序点击不在同一通道，表现为“页面像卡死、点了没反应”。 |
| **Chromium 无 CDP 端口时 `background` 也瞬移物理鼠标并全局串行阻塞** | `native-win/src/input/mod.rs:124` `Kind::Chromium` → `native-win/src/input/brief_focus.rs` | 临时聚焦 → 60 ms sleep → 真 SendInput（移动全局光标）→ 50 ms sleep → `SetCursorPos` 还原 → 20 ms sleep；并持全局独占 `GATE.exclusive()`，其他 app 的后台消息也被迫排队。默认 Chrome/Edge 不开 `--remote-debugging-port`，`cdp.js:136-156` `resolvePort` 返回 null，大量网页点击落进这条分支。 |
| **`background` 回复被强制写成 `effect:"unknown"`，模型盲重试** | `native-win/src/win/router_input.rs:150-154` | 即便 PostMessage / MSAA 已经生效，返回 JSON 也被覆盖为 `verified:false, effect:"unknown"`。模型看不到确认就重复点击或改坐标重试，加剧页面乱跳。 |
| **UIA `route="uia"` 只有 Invoke/Select 且不还原前台** | `native-win/src/win/router_input.rs:157,263-275`；`docs/windows-input-spike.md:28-30,51,65` | UIA Invoke/Select 在本机 spike 实测会把目标应用带到前台，而代码 `uia_invoke` 没有 `focus::snapshot()` / `focus::restore()`；Value.SetValue/Toggle/Expand 未接入后台。 |
| **语音场景看不到虚拟光标的剩余断点** | ① `src/agent/early.js:88-100,113-122`；② `src/engine.js:121-127` + `AgentCursorWindow.cs:113-119`；③ `HudWindow.Wire.cs:11`（3.5 s 空闲销毁）；④ `src/agent/run-tools.js:140` `p.native` 不发 `step` | ① 用户说“打开 XX”时早期预启动 `early` 动作直接 `rt.run` 不发 `step`；② `type/key/scroll` 不带 `point`，未绑窗口时落在物理鼠标旁偏移处；③ 模型思考/页面加载超过 3.5 s 光标即销毁（`gaps.md` S2、R9-1 实测 5 s 截图无光标）；④ 直接 native 工具调用绕过 `onStep`。 |

> 注：`CursorCompanion.Follow` 的完整链路已核实为：Node 发 `step`（`engine.js:105` → `run-tools.js:295` `r.emit`，或 `run-tools.js:236` mark 手工 emit；外部 MCP 走 `src/agent/runs.js:61` `rt.onStep` → `publish`）→ 服务 `src/agent/http.js` SSE `/events` → `app-win/src/codeSkydive.Win/AgentClient.cs:168-207,267-290` 解码（`point`/`x,y`/`target`/`window_frame` 兜底）→ `HudModel.Events.cs:34` `StepReceived` → `HudWindow.Wire.cs:9-11` `companion.Follow` → `AgentCursorWindow.Follow`（`:107-155`）。C# 窗口是纯分层窗（`WS_EX_LAYERED|WS_EX_TRANSPARENT|WS_EX_TOPMOST|WS_EX_NOACTIVATE`），移动只对自己的 `hwnd` 调 `SetWindowPos(..., SWP_NOACTIVATE)`，绝不调用 `SetCursorPos`。**已核实 `CursorCompanion.cs` 全 57 行，不存在所谓“48 DIP 邻域隐藏”逻辑**；看不到的核心原因是 **事件不发 + 3.5 s 销毁 + point 为空**。

### 6.2 P0（立即可改，改动小、收益最大）

| # | 改造点（精确文件与函数） | 具体改法（方案，不在本次调研中改代码） | 预期效果 |
|---|---|---|---|
| P0‑0（新增，最高优先） | `src/executor/native.js:217-220,229`（`type`/`key`/`drag`/`scroll`）+ `src/engine.js:121-127` + `native-win/src/win/router_input.rs:77,98,108` | **把后台路由贯通到键盘/拖拽/滚轮**：Node `type`/`key`/`drag`/`scroll` 默认透传 `route: opts.route || process.env.CODESKYDIVE_CLICK_ROUTE || "background"`（仅当明确走 physical 才传 `"physical"`）；Rust 侧 `type` 的 `route` 缺省值改为 `"background"` 或在 Node 永远显式传值。这样“打字、快捷键”不再默认 `auto` → `physical_type/physical_key` 抢全局鼠标。 | 直接消除 agent 边执行边抢用户键盘焦点与鼠标的最大剩余来源。 |
| P0‑1 | `native-win/src/win/router_input.rs:122,143-159` `click` 与 `input/mod.rs:107-125` | Rust `route` 默认保持 `"background"` 或由 Node 保证永远显式传 `background`；带 `modifiers` 的 click 不再让 `engine.js:116` 直接切 `"auto"` 物理，先在 `post.rs` 的 `with_mods`（已有 AttachThreadInput+`SetKeyboardState` 能力，`post.rs:28-52`）后台尝试，失败再报 `needs-focus`。同时取消 `:150-154` 对所有 background 回复一刀切 `verified:false`：返回真实投递状态 + 本地 UIA 状态/区域 luma 轻量回读。 | 修饰键点击不再直接切物理鼠标；模型拿到真实反馈减少盲重试。 |
| P0‑2（状态：Node 已落地，防回退与 Rust 侧收尾） | `src/agent/run-tools.js:81-91` `focusApp`（mtime 23:03 已改） | **已落地**：23:03 版本已对 `observe/click/scroll` 默认跳过 `focusSession`（`CODESKYDIVE_LEGACY_FOCUS !== "1"`）。需保留此默认，并确认外部 MCP `act` 与 Rust `physical_click` 不通过其他入口强制 `focus_session("begin")`。 | 防止后续并行合并把 `focusApp` 默认行为改回去。 |
| P0‑3（状态：Node 已落地，坐标精度与覆盖面待补） | `src/agent/run-tools.js:214-243` `clickMarkCall`（mtime 23:03 已改） | **已落地**：不再硬编码 `physical`，已加 `captureId` 校验与 `step` emit + 120 ms 预滑行。需补验：① mark `bbox` 换算的窗口原点（对照 `gaps.md:233-234` R13-5/6）；② 120 ms 预滑行与 C# 0.17 s glide（AgentCursorWindow.cs:25）对齐；③ `p.native`（`run-tools.js:140`）与 `early.js` 动作补发 `step`/`cursor` 事件。 | mark 点击与直接 native/early 动作都有可见虚拟光标。 |
| P0‑4 | 动作事件协议升级：`src/engine.js:105-111`（已有 95 ms 预滑行）、`src/agent/run-tools.js:292-296`、`app-win/src/codeSkydive.Win/CommandBar/HudWindow.Wire.cs:9-11` | 在 23:03 已有的“click 前发 `step` + 95 ms sleep”基础上升级为显式相位事件（或扩展 `step` 可选字段 `phase`）：`approach`（模型 tool call 参数一解析出目标点即预发）→ 动作真正下发前按**实际已滑行进度**计算剩余时间（不死等固定 95 ms）→ 到位发 `press` 触发 `PulseClick` → 结束 `done`、被新 steer/中止打断 `cancelled`。对 `type/key/scroll` 把落点改为当前目标控件/焦点元素的 UIA 中心点而非 `null`。 | 光标先到达再点击，打字/滚动也有视觉落点。 |
| P0‑5 | `app-win/src/codeSkydive.Win/CommandBar/HudWindow.Wire.cs:11`（空闲 3.5 s）、`Companion/AgentCursorWindow.cs:102-105` 与 `:116-118`（slot 偏移未乘 DPI scale）、`Companion/CursorCompanion.cs:23` | ① `idleTimeoutSec` 运行期间延长到 **≥ 12 s**（或 run 未结束不销毁，run 结束走 `RunEnded` 的 1.8 s 淡出），解决 `gaps.md` R9-1 的 5 s 截图无光标；② 明确截图排除语义：若希望用户在系统截图/录屏里也能看到 AI 光标（演示/录课），保持不调用 `WDA_EXCLUDEFROMCAPTURE`；若只想人眼看到而不污染 agent 截图，调用 `SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE)` 并让 Rust 截图同步排除该 `hwnd`（OpenAI 的叠层光标默认对观察者可见，建议默认保留可见）；③ 修正 `:117-118` 初始偏移乘 DPI `scale`。 | 用户和截图里都能稳定看到 AI 光标，不会因为思考 4 秒就消失。 |
| P0‑6 | `native-win/src/input/brief_focus.rs:75-107` `run_brief` 与 `input/mod.rs:124,136` | ① 在进入 `brief_focus` 前先查 `GetLastInputInfo`：若用户最近 **800 ms** 内有真实鼠标/键盘活动，先让位（最多等 1.5 s，仍活跃则返回 `user_busy` 让上层换 CDP/UIA，绝不硬抢）；② 缩短固定 sleep：60 ms 激活等待改为轮询 `GetForegroundWindow()==target`（每 5 ms 查，命中即走，上限 50 ms），50 ms 后睡改为帧/AX 变化确认或 ≤20 ms 最小间隔；③ 评估把 `Kind::Chromium` 优先级交给已存在的 CDP 通道。 | 削减每次后台物理点击 130 ms 固定 sleep 中的大部分，减少与用户抢鼠标的体感冲突。 |
| P0‑8（新增：补齐安全底线） | 全局 Esc / 双击 Esc / 物理鼠标接管：仿 `app-win/src/codeSkydive.Win/VoiceKeyMonitor.cs:75,89` 新增 `WH_KEYBOARD_LL` + `WH_MOUSE_LL`（过滤 `LLKHF_INJECTED`）→ `Model.Stop()`（`AgentClient.StopAsync`，`AgentClient.cs:126-134`） | Windows 当前**完全没有全局 Esc 或物理鼠标中止钩子**（中止只有 HTTP `/agent/stop`、steer、语音 barge-in，或命令栏聚焦时的 Escape）。这是“用户鼠标被抢时无法立刻夺回控制权”的直接原因。只需在 C# HUD 加两个低级钩子：按 Esc（或 1 s 内双击 Esc）立即 `Stop()`；agent 物理兜底动作期间用户真实鼠标移动 >200 px 或点击落在 agent 目标窗口时立即 `Stop()`（普通后台动作下用户移动鼠标不应误停）。 | 用户永远一键夺回控制权。 |
| P0‑7 | 浏览器页面优先 CDP：`src/executor/native.js:151-154,193` `viaCdp` | 仓库已经实现 `viaCdp("click", ...)` 且放在 native click 最前面！需排查并放宽 `this.cdp.tryOp` 的适用条件（让已开启调试或托管的 Chrome/Edge 窗口在 planner click 中稳定命中 CDP；CDP `Input.dispatchMouseEvent` 只产生页面内合成鼠标事件，**不移动 OS 光标、不要求窗口置顶**）。未托管浏览器提供一键启用调试/attach 配置，或 Chromium 内部页面用 Playwright `page.locator`（对应官方 `BrowserToolset` ref 点击机制）。 | 浏览器里“我干我的他干他的”最彻底方案：CDP 输入与真实鼠标完全隔离，精度靠 DOM 选择器直接命中。 |

### 6.3 P1（短期落地，1–2 周，进一步追平 Skydive 的速度与稳定性）

| # | 方向 | 精确落点（文件/模块）与算法 |
|---|---|---|
| P1‑1 | **流式 tool call 参数提前预定位（不执行，只预解析坐标）** | 在 `src/agent/` brain 的 `onToolCall` 流式增量回调（`src/agent/loop.js:178` 当前只在整 call 完成后触发）里增量解析 JSON 前缀中的 `x/y/description/mark`（或监听 `approach` hint）：一旦拿到合法坐标就提前发 `cursor` `approach` 事件并做 UIA/元素缓存定位。动作本身仍等参数完整 `status:"completed"` 且权限通过后才执行（严格遵循 OpenAI “completed 才执行”原则）。 |
| P1‑2 | **真正的批处理安全白名单** | 改 `src/agent/pacing.js:29-40`：目前 `batchBlockReason` 第 39 行把所有非键盘（包括已定位的 `mark`/`element` 点击）全拒了，导致 `isBlindClick`（`:30`）成了死代码。改为：允许 `type`（≤6 步）+ 已绑定当前 `captureId` 的 `element`/`mark` 左键点击（无 destructive 修饰键）批处理，批上限仍按 `MAX_BATCH_CLICKS = 2`（非破坏性、非同一点位重复）或保守 3；批前由 Rust/UIA 做元素仍存在+bounds 未变预检（OpenAI `BadgeForm` 的 `allowed()` 执行时再核一次思想），任一失败立即 `break` 并把当前截图+已完成前缀回给模型。 |
| P1‑3 | **过期动作取消与 `steeringRevision` 门控** | 在 `src/agent/loop.js:166-186`：新 steer（`this.inbox` 非空，`:151-152`）时递增 `this.steeringRevision`；每个 tool call 捕获创建时的 `steeringRevision`；在 `this.exec` 真正下发 native 动作前检查 `callSteeringRevision === this.steeringRevision`（且未被更新的同 app `actionSeq` 取代），不等则直接返回 `"cancelled: superseded by user steer"`。这直接对应 Skydive 的 `steeringRevision` + `stopGate`。 |
| P1‑4 | **常驻窗口帧缓存（持续 WGC/DXGI 捕获最新帧，模型按需秒取）** | 在 `native-win` 为目标窗口维持低频/按需 WGC（Windows Graphics Capture）session（Codex 逆向也证实 Windows helper 用 WGC + D3D11 并缓存 capture session），每帧记录 `capturedAt` 与 `frameSeq`；Node `observe` / 动作后截图直接取最近一帧（若年龄 < 80 ms 直接复用，否则只抓最新一帧，不再完整走“请求→排队→截图→编码”往返）。动作后回图同时附帧间像素差统计（判断按钮区域有没有变化），减少模型一轮无效 CoT。 |
| P1‑5 | **Windows 截图编码与模型请求优化** | `src/agent/shots.js:21-22` Windows 目前 `encodeShot` 返回 `scalePng` PNG：改为本地 Rust helper 直接输出 JPEG（质量 80）或 WebP（若模型支持），缩图分辨率默认 `SHOT_WIDTH`（`shots.js:16` 为 1280）可针对 OpenAI 视觉模型调到 **1440**（1440×900 甜点）并配 `detail:"original"`；长会话 `loop.js:132` 保留最近 3 轮截图（`pruneImageHistory(...,3)`）可按模型上下文压力调为 2。 |
| P1‑6 | **CodeAct / 持久运行时已验证脚本通道（针对表单填充与固定流程）** | 官方主指南已对 `gpt-6-astra` 推荐 code execution 而非纯 computer tool（https://developers.openai.com/api/docs/guides/tools-computer-use ）。对我们的招投标/合同表单场景：给 planner 增加受限的 `run_script`（在持久沙箱/页面上下文里执行预审核的 Playwright/元素 API 代码：循环填多个字段、每步读回 `input.value` 断言、失败即停并回当前截图），避免 20 个输入框产生 20 次 LLM 往返。安全限制：工具白名单、禁止任意文件/网络、步数与时间预算、敏感提交步硬拦截（官方菜谱规则）。 |
| P1‑7 | **本地双层安全探针替代逐步重型确认** | 参考 Skydive 系统卡 §10.4.2：第 0/1 层本地规则 + 极快白名单校验 <5 ms 同步完成（app 白名单、动作类型、目标文本黑名单、URL 策略 fail-closed——URL 策略可参考 Codex helper 对浏览器 URL 非 allow 即停的做法）；只有 `destructive / payment / send / permission_change / password` 等进入确认队列（点动作前暂停数秒且支持 Esc/点 Stop 立即取消）。 |
| P1‑8 | **键盘文本与中文输入提速** | 针对长文本输入：优先目标元素 `ValuePattern.SetValue`（先确认不抢焦点）或剪贴板粘贴（写入前备份用户剪贴板文本，`Ctrl+V` 后用延迟恢复定时器恢复原剪贴板，注意用户同时复制时以剪贴板 sequence number 校验未变才恢复，防止覆盖用户刚复制的新内容！）；单个英文字符串才逐键发送。打断时停止剩余 `sentBytes`（借鉴 Skydive `LiveTyping.sentBytes`），绝不重发整段造成重复文字。 |
| P1‑9 | **页面“卡死/点不动”诊断与自恢复阶梯** | 当 click 返回 `covered` 或动作后本地帧差为 0（N 次内无像素/AX 变化）：自动诊断①窗口最小化→不激活恢复但提示用户，②被其他窗口盖住→优先 CDP/MSAA/PostMessage 后台通道（本来就不要求置顶），③Chromium 渲染器卡死/弹模态对话框→读最新 UIA 顶层窗口列表找 modal（模态框 HWND 与主窗口不同，后台坐标发给主窗口自然无效！），④目标为 UAC 安全桌面→明确告知需用户手动处理（Skydive 在 Windows 登录/安全桌面同样受限，见官方帮助页 Windows 说明）。把诊断结论结构化回传模型，避免同一坐标死循环点（现有 `this.futility` 在 `run-tools.js:120,128` 只按相同坐标计数拦截，需同时结合局部像素哈希未变判定）。 |

---

## 7. 一页纸落地架构图（文字框图，便于汇报）

```
用户语音/键盘输入
   │  (流式 partial：仅白名单安全前置动作可预启动，参考 early.js + Skydive "start before you finish speaking")
   ▼
常驻会话 Planner（Responses previous_response_id / WebSocket / CodeAct 持久 runtime）
   │  输出：
   ├─ 浏览器任务 ──► BrowserToolset / CDP（元素 ref / locator / Input.dispatchMouseEvent）──► 不动 OS 鼠标、不抢焦点
   └─ 桌面原生任务 ► computer actions[] / 元素 ref+mark ──► 安全门（本地规则 <5ms 同步 + 风险点才确认）
                                                            │
                                  ┌─────────────────────────┼─────────────────────────┐
                                  ▼                         ▼                         ▼
                        预移动虚拟光标(approach)      动作前快照/索引守卫         用户物理输入监听
                        立即发 cursor SSE             (captureId/bounds/          (重叠点击或 Esc 立即停；
                                  │                    steeringRevision 校验)       普通移动绝不打断后台)
                                  ▼                         │                         │
                        C# 分层光标窗（点击穿透/       后台输入路由阶梯：              中断即 modifiers_up
                        WS_EX_NOACTIVATE，16ms 插值，  CDP → MSAA/Select →          + HeldInputRelease
                        按下缩放+涟漪，永不隐藏）       PostMessage(子HWND) →
                                                      (用户空闲800ms且授权才) 短暂物理兜底
                                  ▲                         │
                                  └──── done/failed ─────────┘
                                                            ▼
                                      常驻帧缓存最新帧 + 局部像素差/AX diff（免重截 RTT）
                                                            │
                                             少量连续动作后回一张图自检（detail: original, 1440×900）
```

---

## 8. 完整来源 URL 清单（均为实际抓取验证的非短链地址）

**OpenAI 官方**
1. Meet Skydive（公告：17×/26×、OSWorld 2.1 11→2 分钟、实时全桌面视频流、audio tokens、屏幕叠加层、鼠标速度可调、用户输入优先、Limitations）：https://openai.com/index/meet-skydive/
2. Using Skydive on Mac and Windows（官方帮助页：`own cursor`、动鼠标/打字可暂停与重新接管指针、Action speed 三档 Deliberate/Balanced/Fast 与 Model speed Default/Fastest 独立、50 credits/min 与 Fastest 5 分钟 2,500 credits、双击 Esc 1 秒、Windows 任务栏设置）：https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows
3. GPT‑6.1 Terra System Card Addendum — §10 Skydive（模型为 GPT‑6.1 Terra；§10.4.2 两级低延迟同步 safeguards probes 与召回率表；§10.4 同步在动作前拦截）：https://deploymentsafety.openai.com/gpt-6-1-terra/skydive
4. OpenAI Computer Use 主指南（GA `computer` 工具、`actions[]` 顺序执行、9 种动作、`status:"completed"`、`detail:"original"`、BrowserToolset `read_page`/`ref`/`allowed()` 复核、`ComputerToolset`、CodeAct `exec_py/exec_js` 与 `gpt-6-astra` 推荐 code execution、`reasoning:{effort:"low"}`）：https://developers.openai.com/api/docs/guides/tools-computer-use （canonical：https://platform.openai.com/docs/guides/tools-computer-use ）
5. OpenAI Computer Use 集成菜谱（`detail:"original"` 与禁用 `high/low`、1440×900 与 1600×900、30,000 patch 拒请求不自动缩、缩图坐标回映射、修饰键 `keys` 按住与释放、拖拽 path 归一化、迁移对照表 Preview `computer-use-preview` 单 action/1024×768 → GA `computer` 批 `actions[]` / `gpt-6.1-sol`、Confirm at the point of risk / Pre-approval 表）：https://developers.openai.com/api/docs/guides/tools-computer-use-integration
6. OpenAI Images and Vision 指南（32×32 patch 公式、multiplier 1.2、30,000 patch 硬拒、`gpt-6-astra`/`gpt-5.6-terra` `high` 2,500 patch 预算与 `original` 规则、`detail` 各档适用场景表）：https://developers.openai.com/api/docs/guides/images-vision
7. GPT‑6 Astra 官方发布页（ScreenSpot‑Pro 92.7% vs 76.9%、OSWorld 2.0 72.6%/40min vs 65.7%/75min、Mind2Web harness+Astra 1.9×、API Fast mode 2× 速度 2× 价格）：https://openai.com/index/gpt-6-astra/
8. CUA 研究博客（Operator 背后的 CUA：像素输入 + RL、虚拟鼠标键盘、SL/CoT 自校正循环、OSWorld 38.1% / WebArena 58.1% / WebVoyager 87%、文本编辑弱点）：https://openai.com/index/computer-using-agent/
9. Operator System Card（SL 负责感知与点按控制、RL 负责推理/纠错/适应意外事件）：https://openai.com/index/operator-system-card/
10. ChatGPT agent 官方公告（2025‑07‑17 合并 Operator；云端“its own virtual computer”、文本/视觉浏览器/终端工具切换、takeover 与确认）：https://openai.com/index/introducing-chatgpt-agent/
11. ChatGPT Atlas 官方公告（2025‑10‑21 浏览器，非 OS computer use；agent mode 不能访问本机其他 app/文件系统）：https://openai.com/index/introducing-chatgpt-atlas/
12. 2025‑03‑11 发布 computer-use-preview 的公告：https://openai.com/index/new-tools-for-building-agents/
13. 旧 `computer-use-preview` 模型页（Shut down、8192 context、$3/$12）：https://developers.openai.com/api/docs/models/computer-use-preview
14. OpenAI 官方示例仓库（openai/openai-cua-sample-app，README 明确持久 JS/Python runtime 与 Code 组合动作减少模型往返，以及 Native 模式；Python 分支直接控真鼠标）：https://github.com/openai/openai-cua-sample-app
15. OpenAI WebSockets 推理加速博客（agentic loop 避免重复上传上下文/HTTP 往返）：https://openai.com/index/speeding-up-agentic-workflows-with-websockets/

**第三方逆向 / 解读（非官方，引用已分级标注）**
16. 青云 echovic 对 ChatGPT.app Computer Use / Codex Computer Use.app / `@oai/sky` 的静态与动态边界逆向（10 个 API、AX tree revision/element_index、RefetchableSkyshotAXTree 等价重定位、CGEvent postToPid、Windows `codex-computer-use.exe` `screenshotId`/bounds/用户输入守卫、SendInput、WGC+D3D11、URL policy fail-closed、Esc 退出码 130）：https://www.echovic.com/blog/ai/chatgpt-computer-use-plugin-security-analysis/
17. Valen‑Team / open‑skydive（上海交大/复旦等学生团队对 Skydive macOS 客户端的逆向文档 `docs/observations.md`，含 `AppEventQueues.Action`、`LiveKitWebRTC`、`DesktopDrawingOverlay`、`HeldInputRelease`、`displayGeneration`/`steeringRevision` 等符号，以及开源双脑 CUA 复现）：https://github.com/Valen-Team/open-skydive/blob/main/docs/observations.md （仓库根：https://github.com/Valen-Team/open-skydive ；本地性能日志口径说明：https://github.com/Valen-Team/open-skydive/blob/main/docs/performance.md ）
18. Zharf AI 对 Skydive 发布视频末帧读数与 Folkbench 协议分析的中文/英文综述（4,656/276/178 ms 来自视频末帧转读、LiveKit/H.264/控制信道分析）：https://zharf.ai/en/blog/openai-skydive-chatgpt-computer-use-gpt-6-1-terra
19. Anthropic《Developing a computer use model》（像素计数训练、翻页书式截图漏瞬时状态导致慢且易错的官方复盘，作为对照）：https://www.anthropic.com/engineering/developing-computer-use
20. OSWorld 官方评测基准站：https://os-world.github.io/ ；Skydive 使用的 OSWorld 2.1：https://osworld-v2.xlang.ai/

---

## 9. 未能从公开渠道确认的事项（诚实边界）

- Skydive 生产环境的**确切视频分辨率、固定帧率、码率、端到端 P50/P95 网络 RTT、服务端是否使用专用 CUA 蒸馏头**官方均未公开（只有 H.264 / LiveKit 等客户端符号级第三方证据，且 Valen 明确写未能从字符串确认服务端动作 JSON 全部字段名）。
- Skydive 官方未公布 OSWorld 2.1 的具体成功率（只公布耗时对比与“准确率相近”），也未公布 ScreenSpot-Pro 在 Terra/Skydive 下的单独分数（92.7% 是 GPT‑6 Astra 的）。
- Codex Windows helper 的 `SendInput` 路径在 Skydive Windows 版中是否有专门的后台窗口消息/额外光标通道分支，没有公开源码或动态抓包证据——因此本文给出的 Windows“我干我的他干他的”方案是基于公开 Win32/CDP/UIA 能力与本仓库实测路线对比得出的工程最优解，而非声称复刻了某个未公开的 OpenAI 私有 API。
