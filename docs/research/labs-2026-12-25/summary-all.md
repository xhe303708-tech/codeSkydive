# codeSkydive 速度、精度与“双鼠标互不干扰”总调研与落地总报告（Summary All）

> 汇总范围：8 条赛道（OpenAI Skydive/CUA、Anthropic Claude Computer Use、Google Gemini Computer Use、Microsoft UIA/SoM/OmniParser/UFO、字节 UI-TARS 与 Qwen grounding 系、GitHub 顶级开源 computer-use 与虚拟鼠标框架、本仓库 Windows 执行链路解剖、macOS 多光标对照与新 Logo 光标视觉）。
> 调研日期：2026-12-25（UTC+8）。
> 纪律声明：全程**只读**——未修改 `codeSkydive-main` 下任何文件、未杀任何进程、未驱动本机真实鼠标键盘、未跑 live 测试、未下载模型权重、未调用扣费 API、未安装任何 Skill。所有写入仅限 `docs/research/labs-2026-12-25/` 下的报告文件。

---

## 0. 给决策者的 10 条核心结论

1. **OpenAI Skydive 的快，来自“流式连接 + 持续观测 + 增量动作/转向”，不是单纯模型更会点。** 官方对比的是**同一个模型 GPT‑6.1 Terra**（旧 ChatGPT computer use Fast 档 vs Skydive Default/Fastest）：看新信息到点击的响应时延快 **17× / 26×**，但 OSWorld 2.1 端到端每任务耗时是 **11 分钟 → 约 2 分钟（>5×）**，准确率官方只说“相近”。核心架构变化是：模型不再“要截图→拿截图→再要截图”翻页式循环，而是 **全桌面实时视频流持续进模型（动作执行期间也在看）+ 语音直接以 audio tokens 进模型 + 模型未说完话/未生成完动作就能开始前期动作**。
2. **Skydive 官方并没有实现“同一桌面两套互不干扰的鼠标”。** 官方帮助页一边说 “Skydive can use its own cursor to make the change”（有自己的光标视觉/叠加层），一边明确写：**“Moving your mouse or typing can pause Skydive, but some actions may continue. When you stop moving your mouse, Skydive may take control of the pointer again.”**（你动鼠标或打字可暂停它，停下后它可能重新接管指针。）也就是说官方是“同一系统指针 + 用户优先抢占/暂停 + 屏幕叠加光标与绘图”。**用户要的“我干我的他干他的、绝不动我的物理鼠标”必须走后台定向输入（CDP / PostMessage / MSAA），在隔离度上做得比官方 Skydive 更进一步。**
3. **我们仓库 Windows 端“抢用户鼠标”的最大剩余根因已经精确定位：点击的默认后台化只改了一半，`type / key / drag` 根本没传 `route`！** 调研期间并行代码 lane 在 **23:03:24** 已经把普通 click（`src/engine.js:116`）和 `mark` 点击（`src/agent/run-tools.js:239`）默认设为 `route="background"`，并让 `focusApp` 对 observe/click/scroll 跳过前置聚焦（`run-tools.js:85`），还给 click 加了 95 ms 光标预滑行。**但 `src/executor/native.js:217`（type）、`:219`（key）、`:220`（drag）发给 Rust 的请求仍不带 `route`**（`engine.js:65` `typeText` → `x.type` 每 12 字符一块、`:123` `pressKey` → `x.key` 都不传 route），到 Rust `native-win/src/win/router_input.rs:77,98,108` 全部 `unwrap_or("auto")` → **`type` 走 `foreground::ensure_for_click` + `physical_type`、`key` 走 `physical_key`、`drag` 走 `physical_drag`（真实全局 SendInput + 抢前台）**。此外 click 只要带 `modifiers` 或 `option`（`engine.js:116`）也会切到 `"auto"` → Rust `:158` `physical_click`。
4. **“页面卡死无法点击”与“鼠标被瞬移”在 Chromium 与 XAML 上是两类明确的后台能力断点。**
   - Chromium/Electron：默认浏览器没有 `--remote-debugging-port`，`cdp.js:136-156` `resolvePort` 返回 null，`PostMessage` 又被 Chromium 页面区域忽略，于是 `route="background"` 落到 `native-win/src/input/mod.rs:124` → `brief_focus::click`：**全局独占 `GATE.exclusive()`（所有其他 app 的后台动作也跟着排队）+ 固定 sleep 60/50/20 ms（≥130 ms）+ 真实 SendInput 移动全局光标 + 事后 `SetCursorPos` 还原**。它名义上叫 background，实际上每次点击都会瞬间动一下用户的鼠标并切焦点。
   - XAML（WinUI 3 / UWP）：后台只支持**无修饰左键单击的 MSAA**（`accSelect`/`accDoDefaultAction`），`Esc / Return / Tab / 方向键 / 组合键 / 滚轮 / 拖拽` 全部返回 `needs-focus`（`input/mod.rs:114-122,135,158,186-197`）。结果是“左键点动了，后面一步快捷键/回车要么失败、要么切去 physical 抢鼠标”，用户体感就是页面卡死、点击乱跳。
   - 更糟的是 Rust `router_input.rs:150-154` 把所有 `route="background"` 回复**强制覆盖为 `verified:false, effect:"unknown"`**，即便 MSAA/PostMessage 已生效也不告诉模型，模型拿不到反馈就重试。
5. **精度最高的路径是“结构化元素定位 + 执行前缓存守卫”，纯像素坐标只是兜底。**
   - OpenAI GA `computer` 工具要求 `detail:"original"`（禁用 `high/low`），缩图甜点是 **1440×900 与 1600×900**，坐标基于发送图像左上角像素；其 `BrowserToolset` 用 `read_page` 拿元素 `ref` 点击，并在执行前用 `allowed()` **重新绑定核验元素仍然允许点击**。
   - Microsoft UIA / SoM 直接用 `BoundingRectangle` 中心 `((l+r)/2,(t+b)/2)` 或元素编号点击，绕开模型读像素误差；但**官方 Pattern 机制 ≠ 本机实测**：本仓库 spike 实测 UIA `Invoke/Select/Value/Scroll` 会把目标拉到前台，而 **MSAA `accSelect/accDoDefaultAction` 和 PostMessage 不会**。
   - Codex `@oai/sky` 的逆向证据给出了最完整的“防旧快照点错”做法：`element_index` 只在树修订 lineage 内有效、动作前重取并做“等价元素唯一匹配”（不唯一就重观察，绝不瞎点）；Windows 坐标动作携带 `screenshotId` 并核验窗口句柄/进程、`bounds` 未变、捕获后无用户输入失效。
6. **各实验室坐标与批处理规范完全不同，绝不能用一个解析器硬套。** 模型坐标约定、图像尺寸上限、批处理返回协议差异很大（详见 §2 横向对照表）：例如 Qwen2.5-VL/UI‑TARS‑1.5 返回的是 **smart_resize 后图的绝对像素**（factor=28），而 Gemini/UI‑TARS‑1.0/Qwen3‑VL 返回 **0–1000 归一化**，OpenAI GA 和 Claude 返回 **发送图像像素**。坐标错配是“持续往一个方向偏”的头号原因。批处理方面：OpenAI GA 是单个 call 的 `actions[]`（批后回一张截图）；Claude 是同一响应多个 `tool_use` block（**必须串行、首败即停、每个 block 回 `tool_result` 并带 `toolset_name`**），**官方并不原生支持单个 tool input 里挂动作数组**。
7. **虚拟光标在 Windows 的实现底座已经是正确路线（纯分层窗、不动真鼠标），用户看不到它的原因是“事件没发 + 超时太短 + 落点为空”。** `AgentCursorWindow.cs:102-105` 使用 `WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE` 分层窗，点击穿透、永不激活窗口；有 16 ms 插值滑行（`GlideDurationSec = 0.17` s，`:25`）和 `PulseClick()` 预烘焙脉冲帧动画（`:167-188`）。断点是：① 早期语音 `src/agent/early.js:88-100`（open）、`:113-122`（undo）与 `p.native`（`run-tools.js:140`）不发 `step` 事件；② `type/key/scroll` 步骤点传 `null`（`engine.js:121-127`）；③ `HudWindow.Wire.cs:11` 非忙时空闲 **3.5 s** 就销毁光标，模型思考/加载超过 3.5 s 光标消失（正对应 `docs/windows-parity/gaps.md` S2 与 R9-1“5 秒截图看不到光标”）；④ 预滑行只等 95/120 ms < 0.17 s 滑行时长，光标没到位动作就执行了。
8. **“用户随时夺回控制权”的底线在 Windows 尚未实现。** 计划文档写明“Esc 与物理鼠标大幅移动立即停止 agent”，但 `lane7` 全量检索 Node 与 Rust 输入层均未发现全局低级钩子：当前中止只能走 HTTP `/agent/stop`（`http.js:82`）、steer、语音 barge-in，或者**命令栏自身持有焦点时**的 XAML Escape。一旦 agent 在后台/前台把焦点给了别的窗口，按 Esc 停不了它。必须补 `WH_KEYBOARD_LL`（过滤 `LLKHF_INJECTED`）+ 策略化的 `WH_MOUSE_LL`（或仅在物理兜底动作期间监听鼠标冲突）。
9. **开源项目的“虚拟鼠标”必须分三类看，别被 Demo 视频骗了：** ① **视觉假光标 + 后台输入**（`trycua/cua` 的 `WS_EX_TRANSPARENT|WS_EX_LAYERED` 覆盖层 + per-session `RenderMap`；`jnx03/windowncomputeruse` 的 tkinter 覆盖层 + `PostMessageW`）——真不动用户光标，但消息会被部分窗口丢弃；② **页面 DOM 假光标**（Skyvern `cursorOverlay.js`、browser-use `buildDomTree.js`）——只是注入网页里的 `pointer-events:none` div，离开浏览器网页就没用，但搭配 CDP 输入效果极佳；③ **隔离桌面**（Bytebot 的 Xvfb+x11vnc、E2B 的 microVM、微软 OmniTool 的 Win11 VM）——隔离最彻底但软件得在 VM/容器里跑。**Windows 同一交互桌面只有一个系统光标**，Interception 这类过滤驱动也只能按设备追踪输入，第二光标仍需自绘。
10. **“快慢分层”是开源界唯一可落地的亚秒级单步路线：** 大模型只做任务规划与异步纠偏（截图历史滑窗 3–5 张），**定位优先走 UIA/DOM/SoM（20–80 ms），未命中再走裁剪放大 + 小模型 grounding（150–800 ms），最后才上云端大模型**。ScreenSeekeR 用候选区逐级裁剪把 OS‑Atlas‑7B 在 ScreenSpot‑Pro 上的准确率从 **18.9% 提到 48.1%**（整屏高分辨率对小图标太不友好）；UI‑TARS‑desktop SDK 把规划模型与执行 Operator 解耦、截图历史只保留最近 5 张，都是公开可核的做法。

---

## 1. 先分清概念：Skydive 家族的 4 个东西不是一回事

| 名称 | 性质 | 模型与动作协议 | 光标/鼠标真实机制 | 权威来源 URL |
|---|---|---|---|---|
| **OpenAI CUA 研究模型**（2025‑01‑23） | Operator 背后的模型 | 纯像素输入 + SL（屏幕感知与点击）+ RL（推理与纠错）；不依赖 DOM/OS API | 论文原话 “uses a virtual mouse and keyboard”；Operator 跑在云端虚拟电脑浏览器 | https://openai.com/index/computer-using-agent/ ；https://openai.com/index/operator-system-card/ |
| **API `computer` 工具（GA） vs 旧 `computer_use_preview`** | 开发者 API 工具规范 | GA：`computer_call.actions[]` 有序批处理（click/double_click/drag/move/scroll/keypress/type/wait/screenshot）；Preview：每 call 仅 1 个 `action`，`computer-use-preview-2025-03-11` 已关停 | 宿主 driver 执行；官方要求 `detail:"original"`、1440×900 / 1600×900；推荐 `gpt-6-astra` 时用 CodeAct 代码执行 | https://developers.openai.com/api/docs/guides/tools-computer-use ；https://developers.openai.com/api/docs/guides/tools-computer-use-integration |
| **Codex / ChatGPT 桌面旧 computer-use 插件（`@oai/sky`）** | 桌面 App 内嵌的本地工具桥 | 10 个 JS API（`click/get_app_state/set_value/...`）→ JSON-RPC over Unix Socket → 签名原生 helper | macOS：AX 点击或 `CGEvent` **postToPid** 定向投递目标进程；Windows（逆向）：WGC+D3D11 截图、UIA cache、**SendInput**，带 `screenshotId`/bounds 守卫 | https://www.echovic.com/blog/ai/chatgpt-computer-use-plugin-security-analysis/ （第三方静态逆向） |
| **Skydive（2026‑12‑14 macOS，12‑18 Windows）** | ChatGPT 桌面端全新实时 computer use 产品界面 | 官方系统卡：使用 **GPT‑6.1 Terra**；实时语音 audio tokens + 全桌面实时视频流 + 实时动作/转向 | “its own cursor” 视觉 + `DesktopDrawingOverlay` 屏幕圈点/绘图/文字叠加；**底层仍接管系统 pointer**，靠“用户输入优先 + 动鼠标/打字暂停”协调 | https://openai.com/index/meet-skydive/ ；https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows ；https://deploymentsafety.openai.com/gpt-6-1-terra/skydive |

---

## 2. 顶级实验室与开源模型横向对照（坐标、分辨率、批处理、安全、基准与延迟）

### 2.1 坐标系、截图尺寸与坐标反算（最容易踩坑的一张表）

| 模型 / 接口 | 模型坐标约定 | 官方推荐截图 / 尺寸上限 | 反算到真实物理屏幕公式（先算截图像素再映射屏幕） | 批处理协议 | 来源 URL |
|---|---|---|---|---|---|
| **OpenAI GA `computer`** | **发送图像素**（左上角原点） | `detail:"original"`，禁用 high/low；甜点 **1440×900、1600×900**；32px patch 上限 **30,000**（超出直接拒请求不自动缩） | `px = clamp(mx,0,sentW-1)`；`srcX = round(px*srcW/sentW)`；`screenX = frameLeft + round(srcX*frameW/srcW)` | `computer_call.actions[]` 顺序执行，批后回 **1 张**新截图，`previous_response_id` 续接；`pending_safety_checks` 非空先确认 | https://developers.openai.com/api/docs/guides/tools-computer-use ；https://developers.openai.com/api/docs/guides/tools-computer-use-integration ；https://developers.openai.com/api/docs/guides/images-vision |
| **OpenAI `gpt-6-astra` 代码执行（CodeAct）** | 代码内 `pyautogui`/`Playwright` 坐标（与 runtime viewport 一致） | 示例 viewport **1440×900** | 由代码内 API（如 `locator.click()` 或 pyautogui 屏幕尺寸）直接处理，模型不输出离散像素也准 | 一段代码里循环多步、自检 `input.value`/截图，只回传需要的文本或 `display(screenshot)` | https://developers.openai.com/api/docs/guides/tools-computer-use ；https://github.com/openai/openai-cua-sample-app |
| **Anthropic Claude Computer Use** | **整屏截图像素**（`zoom` 后仍用整屏坐标系，不是裁剪图坐标！） | 旧档（4.6 家族等）长边 **1568** / **1.15 MP**（超限静默缩图）；高档（Opus 4.7+ / 20260801 toolset）长边 **2576** / **4,784 tokens**（`⌈w/28⌉×⌈h/28⌉`）；基线推荐 **1280×720**，桌面 1024×768，Web 1280×800 / 1366×768，Opus 4.7 可 1080p；避免 <960×540 | `scale = min(1, 1568/max(w,h), sqrt(1150000/(w*h)))`（高档换常数）；`screen_x = round(api_x * screen_w / display_w)` | 同一响应多个成员 `tool_use` block（**原生不是单 input 数组**）：**串行、首败即停、每块回 `tool_result`（带 `toolset_name:"computer"`，未执行块回固定 Not executed 文案）** | https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool ；https://docs.anthropic.com/en/docs/build-with-claude/computer-use ；https://claude.com/blog/best-practices-for-computer-and-browser-use-with-claude |
| **Google Gemini Computer Use** | **0–1000 归一化**（动作表 0–999；不传 display size） | 固定视口（示例 **1440×900**）保持稳定；默认 screenshot-only（不带 DOM/a11y 树，URL 放 `function_result` JSON 文本） | 官方参考实现 `int(nx / 1000 * imgW)`（建议再 clamp 到 `imgW-1` 防 nx=1000 越界），再按显示器偏移 `(monX+ox)` 与 DPI 比例换算 | `steps[]` 内多个 `function_call`，参考实现逐个执行并逐条回 `function_result`；截图历史默认只留最近 **3 轮** | https://ai.google.dev/gemini-api/docs/computer-use ；https://blog.google/innovation-and-ai/models-and-research/google-deepmind/gemini-computer-use-model/ |
| **UI‑TARS‑1.0 / Qwen2‑VL** | **0–1000 归一化** | `factor=28`（`image_factor`），宽高比上限 **200** | `x_px = x_model / 1000 * orig_w` | UI‑TARS prompt 动作空间：`click(point=...)`、`left_double`、`right_single`、`drag(start,end)`、`hotkey`、`type`、`scroll`、`wait`、`finished` | https://github.com/bytedance/UI-TARS/blob/main/codes/ui_tars/action_parser.py ；https://github.com/bytedance/UI-TARS/blob/main/README_coordinates.md |
| **UI‑TARS‑1.5 / Qwen2.5‑VL** | **smart_resize 后图的绝对像素**（不是归一化！调用 `qwen25vl` 解析器时传 `factor=1000` 会被忽略） | `IMAGE_FACTOR=28`；UI‑TARS Python `min_pixels=100×28², max_pixels=16384×28²`；Doubao `max_pixels=5120×28²` | 先本地复算 `smart_resize(h,w)` 得到 `resized_w,h`（round_by_factor，上限抬升用 ceil、缩小用 floor），再 `x_px = x_model / resized_w * orig_w` | 同上；UI‑TARS‑desktop `@ui-tars/sdk` 规划模型与执行 `Operator` 分离，执行循环只带最近 **5 张**截图，默认 `maxLoopCount=25`（硬上限 100） | https://raw.githubusercontent.com/QwenLM/Qwen2.5-VL/main/qwen-vl-utils/src/qwen_vl_utils/vision_process.py ；https://github.com/bytedance/UI-TARS-desktop/blob/main/packages/ui-tars/action-parser/src/actionParser.ts ；https://github.com/bytedance/UI-TARS-desktop/blob/main/docs/sdk.md |
| **Qwen3‑VL** | 回到 **0–1000 归一化** | factor 改为 **32**（`min_pixels=65536, max_pixels=16777216`） | `x_px = x/1000 * orig_w`（再乘 DPR `scaleFactor` 到物理像素） | 同 Qwen 系解析器按 `model_type` 分支 | https://help.aliyun.com/zh/model-studio/vision |

**通用 Windows 多 DPI 铁律（三家官方原则 + 本仓库实测教训合并）：**
1. 进程必须 **Per-Monitor V2 DPI Aware**；`BoundingRectangle`、`SetCursorPos`、`PrintWindow`/WGC 位图尺寸统一用**物理像素**口径。
2. 每次观察把 `{tokenId, captureId, sentW, sentH, sourceW, sourceH, frameLeft, frameTop, frameW, frameH, createdAt, steeringRevision}` 打包成不可变 token，模型返回的坐标**只允许**用这个 token 反算，严禁用可变的全局 `lastSize`。
3. `SendInput`/`WM_*` 落点前校验 `0 ≤ x < sourceW, 0 ≤ y < sourceH`；缩放必须保持宽高比，绝不拉伸；`PostMessage` 用 `ScreenToClient(子 HWND, &pt)`（`native-win/src/input/surface.rs:58-61` 已有）并处理 Win11 DWM 不可见边框偏移。

### 2.2 准确率、延迟与技巧（严格区分官方数据、图读近似与未公开）

| 对象 | 公开成绩（口径已标） | 公开延迟 | 官方验证有效 vs 官方实测“没用”的技巧 | 来源 URL |
|---|---|---|---|---|
| **Skydive（GPT‑6.1 Terra）** | OSWorld 2.1 每任务 **~11 min → ~2 min**（官方未公布通过率）；响应时延快 **17×（Default）/ 26×（Fastest）**。媒体转读发布视频末帧单次点击：4,656 ms → 276 / 178 ms（第三方读数，非官方正文表） | 官方未公布单次 ms；第三方视频帧读数 276/178 ms；官方限制承认仍需等 app/网页响应 | 有效：全桌面持续视频流（动作执行中也能看）、audio tokens 直进模型、边说边干（early start）、Model speed 与 Action speed 分离（Deliberate/Balanced/Fast）、两级低延迟同步安全探针、在风险点才确认（发送/永久删除前停数秒） | https://openai.com/index/meet-skydive/ ；https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows ；https://deploymentsafety.openai.com/gpt-6-1-terra/skydive ；https://zharf.ai/en/blog/openai-skydive-chatgpt-computer-use-gpt-6-1-terra |
| **GPT‑6 Astra（API 模型，非 Skydive 运行时 Terra）** | ScreenSpot‑Pro（no tools）**92.7%**（GPT‑5.6 Sol 76.9%）；OSWorld 2.0 **72.6%（约 40 min）** vs 65.7%（约 75 min）；Mind2Web（harness + Astra）快 **1.9×** | 官方给相对倍数；API Fast mode **2×** 处理速度（2× 价格） | `detail:"original"`、1440×900 / 1600×900、CodeAct 持久 runtime 自检、低 reasoning effort（官方 JS 示例 `reasoning:{effort:"low"}`） | https://openai.com/index/gpt-6-astra/ ；https://developers.openai.com/api/docs/guides/tools-computer-use |
| **OpenAI CUA（2025，GPT‑4o 系）** | OSWorld **38.1%**（人类 72.4%）、WebArena **58.1%**、WebVoyager **87.0%** | — | SL 练像素点击、RL 练纠错；官方自陈弱点：随机字符串 OCR 易错、文本编辑器视觉编辑误差累积、非浏览器环境更不稳 | https://openai.com/index/computer-using-agent/ |
| **Claude Computer Use** | 官方引用评测表 Claude Sonnet 4.5 OSWorld **61.4%**、Sonnet 4 **42.2%**（Google 模型卡对照口径）；Anthropic 官方强调版本与模型强相关 | 未公布统一单步秒数 | **有效**：先文后图（官方原文 “Providing the target description before the image is processed improves click accuracy”）、位置化描述（“the blue Submit button in the bottom-right”）、小目标用 `zoom(region:[x0,y0,x1,y1])`、下拉框/滚动优先键盘快捷键、`zoom` 不换坐标系、每步/每批截图一句话自检。<br>**官方实测无增益（别浪费时间做）**：给全屏叠加网格线、把整屏分块截图（grid overlays & tiling 官方 best practices 明确指出未提升表现）；网格只在特定自定义引导场景另论。 | https://claude.com/blog/best-practices-for-computer-and-browser-use-with-claude ；https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool |
| **Gemini 2.5 Computer Use（10-2025）** | Online‑Mind2Web **69.0%**（官方榜）/ **65.7%**（Browserbase harness）；WebVoyager **88.9%**（自报）/ **79.9%**（Browserbase）；AndroidWorld **69.7%**；OSWorld 当时**不支持 OS 级控制**；**ScreenSpot‑Pro 官方未报告** | 官方博客“同档最低延迟”散点图，图读近似约 **220 s/次任务**（OpenAI CUA ~325 s、Sonnet 4.5 ~280 s）——**图读估计值，非官方公布精确秒数** | 固定视口与干净初始状态；低思考等级跑标准自动化；`safety_decision`（`require_confirmation` 时回 `safety_acknowledgement` 并在确认后**重新截图**再继续）；`disabled_safety_policies` 只是偏好，**服务端仍可能要求确认**，确认代码不可删 | https://blog.google/innovation-and-ai/models-and-research/google-deepmind/gemini-computer-use-model/ ；https://storage.googleapis.com/deepmind-media/Model-Cards/Gemini-2-5-Computer-Use-Model-Card.pdf ；https://ai.google.dev/gemini-api/docs/computer-use |
| **UI‑TARS / Qwen / OS‑Atlas / SeeClick / CogAgent** | ScreenSpot‑Pro（1581 条指令 / 23 应用 / 3 OS 整屏高分辨率）当前 leaderboard：**UI‑TARS‑1.5 61.6%**、Seed‑1.5‑VL **60.9%**、Qwen2.5‑VL‑72B **53.3%**、OS‑Atlas‑7B **18.9%**（论文 v1 早期其他模型分数与当前榜口径不同，勿混用）；OS‑Atlas‑7B 配合 **ScreenSeekeR 级联裁剪后 18.9% → 48.1%** | **ScreenSpot‑Pro 官方不公布延迟**。H100 参照实测（UI‑Vision 文献口径）：UGround‑7B **0.60 s**、OSAtlas‑7B **0.76–0.95 s**、UI‑TARS‑7B 动作预测 **1.7 s**、CogAgent **6.1–6.7 s** | 大模型规划 + 小模型定位分层；高分辨率目标先由 planner 预测候选区域再逐级裁剪放大（1–2 级）再 grounding；本地 UIA/DOM/文本命中就不调 VLM；坐标约定用固定标定尺图（仓库 `convention-ruler.js`）盲测 | https://arxiv.org/html/2504.07981 ；https://arxiv.org/abs/2504.07981 （ScreenSpot‑Pro / ScreenSeekeR）；https://osatlas.github.io/ ；https://github.com/bytedance/UI-TARS |

---

## 3. Microsoft / UIA / SoM 与开源虚拟鼠标机制精要

### 3.1 UIA + SoM 为什么快准，以及 Windows 实测边界（必须同时看官方与本地 spike）

- **优势**：
  - 读 UIA（`Name`、`ControlType`、`BoundingRectangle`、`IsEnabled`、`IsOffscreen`、Pattern 列表）是本地 API，**无 VLM 推理开销、不移动鼠标**。
  - SoM 在截图上给候选元素标数字，模型只需回答“点 `#17`”：消除了模型读像素值和归一化换算的双重误差；中心直接用 `BoundingRectangle` 几何中心，不像视觉检测框可能把阴影/外发光算进去导致框心偏移。
- **本机实测铁律（`docs/windows-input-spike.md:28-38` 已核对）**：
  - UIA **读取**不前移前台；但 UIA **`Invoke` / `SelectionItem.Select` / `ValuePattern.SetValue` / `Scroll` 在本仓库试过的支持应用上都会前移前台/焦点**（当前 Rust `uia_invoke` `router_input.rs:263-275` 还没有做 `focus::snapshot`/`focus::restore` 恢复，与 `docs/windows-executor.md` “Never UIA pattern calls: they bring the target to the foreground” 的要求冲突）。
  - **MSAA `accSelect(SELFLAG_TAKESELECTION)` / `accDoDefaultAction`** 在同一批元素上前移前台为 **0**（`native-win/src/input/msaa.rs:68-93` 已用于后台路径）。所以**后台静默优先顺序应是：CDP（浏览器）→ MSAA（XAML）/ PostMessage（Message）→ 带前台快照恢复的 UIA Pattern → 用户空闲时的 brief_focus / 物理兜底**。
- **Chromium / Electron 的 a11y 树惰性**：Chrome/Edge/Electron 未开启无障碍时 UIA 树只有外壳、Invoke 不响应。需要 Chromium `--force-renderer-accessibility` 或 Electron `app.setAccessibilitySupportEnabled(true)`（Electron 官方说明开启会影响性能，默认不开；本仓库 Cursor 也是带此参数后 MSAA/UIA 才能读回树，见 `windows-input-spike.md:13-14`）。来源：https://chromium.googlesource.com/chromium/src/tools/+/refs/heads/main/accessibility/inspect 、https://www.electronjs.org/docs/latest/tutorial/accessibility/ 。**因此网页首选 CDP DOM 而非 UIA。**

### 3.2 SoM / OmniParser 参数与许可证（可直接抄的配置，避开 AGPL 雷区）

| 参数 | 数值 | 出处（已核源码/模型卡） |
|---|---|---|
| 检测器输入 | 1280×1280 letterbox（填充灰度 114，左上角对齐或去 pad 偏移），stride 8/16/32 | OmniParser v2.0 模型卡 v3 推理示例 |
| 置信阈值 / NMS | `conf = 0.05`（调高到 0.1+ 会开始漏小图标/工具栏按钮）；v3 TorchScript `NMS IoU = 0.45`（Ultralytics predict 的 `iou` 按封装另配） | https://github.com/microsoft/OmniParser/blob/master/util/omniparser.py |
| 语义框去重 / 套框剔除 | IoU 重叠合并 **0.7**；内框被外框覆盖比例 ≥ **0.80** 判冗余；面积 ≤ 0 丢弃 | `util/utils.py` `remove_overlap_new`：https://github.com/microsoft/OmniParser/blob/master/util/utils.py |
| OCR 过滤 / 图标 caption | OCR 置信 **0.8**、OCR 框 IoU **0.1** 去重；图标裁剪 **64×64**、caption batch **128**、`max_new_tokens=20` | 同上 |
| 标注框线宽 | `max(2, min(image_size)/3200)` | `utils.py` |
| UIA ↔ 视觉框合并 IoU | **0.1**（`IOU_THRESHOLD_FOR_MERGE`，刻意低阈值偏“能配对就合并”，合并后以 UIA 名称/类型为准） | UFO `config/ufo/system.yaml` https://github.com/microsoft/UFO |
| UIA 类型白名单与 top‑k | Button, Edit, TabItem, Document, ListItem, MenuItem, ScrollBar, TreeItem, Hyperlink, ComboBox, RadioButton, Spinner, CheckBox, Group, Text；top‑k：plan 2 / semantic 15 / icon 15 | UFO `CONTROL_LIST` / `CONTROL_FILTER_TOP_K_*` |
| **许可证** | **避坑**：`icon_detect`（YOLOv8 / Ultralytics）是 **AGPL‑3.0**；商用/闭源友好的组合是 **`icon_detect_v3`（YOLOv9‑E，MIT）+ `icon_caption`（Florence‑2，MIT）**，仓库解析代码本身 CC‑BY‑4.0。 | https://github.com/microsoft/OmniParser 与 HF `microsoft/OmniParser-v2.0` 模型卡 |

### 3.3 开源项目“看得见虚拟鼠标 vs 不动真鼠标”真相清单

| 项目 | 视觉层实现 | 输入层实现 | 能不能“不动用户物理鼠标”？ | 具体源码/文档 URL |
|---|---|---|---|---|
| **trycua/cua** | Rust Windows 覆盖层 `WS_EX_TRANSPARENT\|WS_EX_LAYERED` 分层窗 + **按 session 分键的 `RenderMap`**（2026‑06 改造：以前进程单例会被多会话互相覆盖），`timeBeginPeriod(1)` 提帧率、脏矩形合成、session 名牌与置顶 ZOrder 管理 | Windows 后台走 PostMessage / UIA / MSAA 梯次 + 前台物理兜底，带窗口 Guard 和消息静默丢弃矩阵 | **后台分支能**（覆盖层 + 消息）；物理兜底分支会动鼠标 | https://github.com/trycua/cua/blob/main/libs/cua-driver/rust/crates/platform-windows/src/overlay.rs |
| **Win:Computer Use（jnx03）** | 独立 Python 进程 tkinter 置顶透明窗，`overrideredirect`、点击穿透；每 50 ms 读 `state.json`，smootherstep `6p⁵−15p⁴+10p³` + 临界阻尼滤波，弹簧 `ω=5.5/duration` | 默认 `PostMessageW(WM_MOUSEMOVE/WM_LBUTTONDOWN/UP)` 到点下 HWND，失败 `_real_click_fallback` 走 pyautogui | **默认能**，pyautogui 兜底会动 | https://github.com/jnx03/windowncomputeruse/blob/main/win_computer_use/mouse.py 、.../overlay.py |
| **Skyvern / browser-use** | **注入网页 DOM 的光标/高亮层**（`z-index` 顶格、`pointer-events:none`），点击画扩散圆环、轨迹小圆点淡出 | 浏览器内部（DOM 定位 / CDP / Playwright）执行点击 | **对页面内点击能**，且用户在浏览器里能直观看到光标移动；但离开网页区域没有光标，也不驱动浏览器外壳地址栏/标签栏 | Skyvern https://github.com/skyvern-ai/skyvern （`cursor_visualization.py`、`webeye/scraper/cursorOverlay.js`）；browser-use `buildDomTree.js`（tag `0.1.48`）https://github.com/browser-use/browser-use |
| **Bytebot / E2B / OmniTool / Agent Arena** | 容器/VM 内真实 Linux 桌面（Bytebot：Xvfb + x11vnc + noVNC + nut‑tree；E2B：microVM Xfce + 流屏）或 Windows 11 VM（OmniTool） | 虚拟机/容器内部的鼠标栈 | **宿主机鼠标完全不动**（因为根本不在宿主桌面操作），代价是软件要在隔离环境里跑，不能在用户当前已开的 App 上直接点 | https://github.com/bytebot-ai/bytebot 、https://github.com/e2b-dev/computer-use 、https://github.com/microsoft/OmniParser/tree/master/omnitool |
| **Self‑Operating Computer / OpenInterpreter OS mode / OpenAdapt 回放 / PowerToys MWB 对端** | 有的画本地屏幕圆圈（Self‑Op `circle_radius=50`、`circle_duration=0.5` 螺旋绕圈！），有的只是改物理鼠标 | `pyautogui.moveTo/click`、OS 全局键鼠或 Windows `SendInputEx` | **不能**：直接移动全局物理鼠标、抢当前焦点（MWB 是跨机器把鼠标移给另一台电脑用，同机只有一个指针） | Self‑Op https://github.com/OthersideAI/self-operating-computer/blob/main/operate/utils/operating_system.py ；MWB https://github.com/microsoft/PowerToys/blob/main/src/modules/MouseWithoutBorders/App/Class/InputSimulation.cs |
| **Interception / 多鼠标工具（MouseMux 等）** | 驱动本身不画光标，需用户态自绘 | 过滤驱动按设备句柄追踪/注入 stroke | 同一 Windows 会话**仍只有 1 个系统指针**；要两个独立光标必须驱动层按设备分流到不同上下文 + 自绘光标，工程复杂度极高，不适合快速落地 | https://github.com/oblitum/interception |

**从开源代码里直接抄到的视觉参数（cua 源码实测值，非拍脑袋）：**
- Fitts 运动时长：源码 `150 + 120·log2(D/W + 1)` ms 钳制 **300–1000 ms**（人感自然，但对我们追求极速太慢，建议用下面的加速版）；spring 刚度参数 **0.72**、peak_speed 900。
- 按压缩扁：**PRESS 0.09**（收缩 9%，即 `scale ≈ 0.91`），进入 **0.05 s**、释放弹簧回弹 **0.22 s**。
- 点击涟漪：`RIPPLE_SECS = 0.52`，半径 **8 → 52 px**，ease‑out cubic，线宽 `4·(1−k)+1`，alpha `0.75·(1−k)`。
- 轨迹拖尾：**0.18 s / 26 步**，头宽 12、尾宽 2、alpha 0.38；悬浮呼吸周期 4 s、摆动 3.3 pt。
- 标签 chip：0.1 s 等待、0.5 s 保持、约 1 s 淡出。
（来源：trycua/cua `cursor-overlay` 相关 Rust crate 源码，具体文件链接见 `lane6-opensource.md` §5。）

---

## 4. 本仓库现状解剖（以 2026‑12‑25 23:20 最新磁盘快照为准）

> **重要同步说明（给 MainAgent 与并行改造 lane）**：调研期间仓库有并行 lane 在改代码。关键文件 `src/engine.js` 与 `src/agent/run-tools.js` 的 mtime 为 **23:03:24**，`HudWindow.Wire.cs` 为 **22:58:15**；`native-win/` 的 `router_input.rs`（13:46）、`brief_focus.rs`（12‑23）未随 Node 改动同步更新。下表严格区分 **“已落地”** 与 **“仍未做”**，避免重复劳动或合并时回退。

### 4.1 语音指令 → 虚拟光标 / 真实点击全链路

```
[麦克风按键] VoiceKeyMonitor.cs (WH_KEYBOARD_LL, :75，过滤 LLKHF_INJECTED :89)
   → HudWindow.VoiceKey.cs:17-37 (Tapped → ToggleListening / Hold → StartVoice)
   → VoiceInput.cs:84-90 (ASR onPartial / onUtterance)
   → HudModel.Voice.cs:62-82 Listen → onPartial 调 Early.Heard(Text)（:62-82）
   → DeliverVoice (:107-154)：Early.Settle (:114) → voiceChecksIntent 时 POST /agent/intent (:125/:138) → Submit (:126/:151)
       ├─ Steer 分支 → POST /agent/steer（继续当前 run）
       └─ Fresh 分支 → AgentClient.RunAsync → POST /agent（AgentClient.cs:57-73）
[Node 服务] src/agent/http.js (:62 POST /agent, :77 steer, :82 stop, :120-141 SSE /events)
   → RunManager.start (src/agent/runs.js:98-137)
       ⚠ 注意：runs.js:111-112 新 run 启动时 `if (prev && !prev.result) prev.stop()` —— HUD 同一时刻只允许 1 个内置 run，发起新语音任务会主动停掉旧任务！
   → AgentRun (src/agent/loop.js) → RunToolbox.exec (src/agent/run-tools.js:122-153)
       ├─ early 提前动作：early.js open/undo（不走 engine.plan）
       ├─ clickMark：run-tools.js:214-243 clickMarkCall（23:03 已加 step emit + background）
       ├─ native 直接工具：run-tools.js:140 runNativeTool（绕过 engine.plan 的 onStep！）
       └─ plan：engine.js executeStep（click/type/key/scroll/drag）→ NativeExecutor（src/executor/native.js）
            ├─ 浏览器：native.js:193 viaCdp("click",...) → cdp.js:191-223 Input.dispatchMouseEvent（需 127.0.0.1 调试端口）
            └─ 其他：codeskydive-native.exe JSON lines（native/client.js）→ Rust router.rs:95-97 → router_input.rs
[事件回流到视觉光标]
   Node 发 type:"step" → SSE /events → AgentClient.cs:168-207 / DecodeStep :267-274 / ParsePoint :276-289
   → HudModel.Events.cs:34 StepReceived → HudWindow.Wire.cs:9-11 companion.Follow(id, agent, pt, line, idleTimeoutSec: IsBusy?10.0:3.5)
   → CursorCompanion.cs:19-29（按 id 查/建 AgentCursorWindow）→ AgentCursorWindow.cs:107-155（分层窗 glide + PulseClick）
```

### 4.2 当前 Windows 各动作的真实输入通道矩阵（23:20 快照实测代码核对）

| 动作与触发条件 | Node 发送 route | Rust 实际落点（`native-win/src/win/router_input.rs` 与 `input/`） | 动真光标？ | 抢前台/焦点？ | 代码位置 |
|---|---|---|---|---|---|
| 普通左键 click（无 modifiers/option） | `"background"`（23:03 已改） | Message 表面 → `PostMessage` `WM_MOUSEMOVE`+DOWN/UP；XAML 表面 → MSAA 左键选择/默认动作；Chromium 无 CDP → `brief_focus` 真 SendInput | Message/XAML **否**；Chromium **短暂是** | Message/XAML **否**；Chromium **短暂是** | `engine.js:116-119`；`router_input.rs:144-156`；`mod.rs:107-125` |
| `mark`（SoM 编号）点击 | `"background"`（23:03 已改） | 同上；点击前 emit `step`（带屏幕坐标点）+ sleep 120 ms | 同上 | 同上 | `run-tools.js:214-243`（`:236,239`） |
| 带 `modifiers` 或 `option` 的 click | `"auto"` | Rust `_ => physical_click`（`ensure_for_click` 前台会话 + `SetCursorPos` + `SendInput`） | **是** | **是（持久会话）** | `engine.js:116`；`router_input.rs:54,158,163-180`；`mouse.rs:87-101,126-175` |
| `route:"uia"` click | `"uia"` | UIA `Invoke` 或 `SelectionItem.Select`（无 Value/Toggle/Expand），无 focus snapshot/restore | 否 | **本机 spike 实测会带前台，代码未还原** | `router_input.rs:157,199-224,263-275`；`windows-input-spike.md:28-30` |
| **`type` 输入文本（非 CDP）** | **未传 `route`**（默认落 `auto`） | Rust `:98` `route=="background"` 才走 `input::type_text`（WM_CHAR）；否则 `:103` `ensure_for_click` + `:104` `physical_type`（Unicode / 长文本剪贴板） | **是（物理输入）** | **是** | `engine.js:53-66`（12 字符分块 `x.type`）→ `native.js:217` → `router_input.rs:96-105` |
| **`key` 按键 / 组合键（非 CDP）** | **未传 `route`**（默认落 `auto`） | 只有显式 `route=="background"` 才走 `input::key`（Message WM_KEYDOWN 等；XAML 非无修饰字符报 `needs-focus`）；默认 `auto` 走 `:111` `physical_key` | **是** | **是** | `engine.js:123` → `keyrepeat.js:9-15` → `native.js:219` → `router_input.rs:106-112` |
| **`drag` 拖拽（非 CDP）** | 不传（`native.js:220` 仅 opts 带才传） | `router_input.rs:77` `route=="background"` 才走 `input::drag`（PostMessage 12 段）；否则 `:83` `physical_drag` 真 SendInput | **是**（默认） | **是** | `native.js:220` → `router_input.rs:74-85` |
| `scroll` 滚轮（非 CDP） | 未传 `route` | Rust `:86-95` `scroll` 分支不看 `route`：数字 `target` 走 UIA `scroll_element`（注意 `uia` Scroll 实测前移焦点）；坐标走 `input::scroll_point`（Message `WM_MOUSEWHEEL`，XAML `needs-focus`，Chromium `brief_focus`） | XAML/Chromium 部分走临时物理 | XAML 失败或 brief-focus | `router_input.rs:86-95`；`input/mod.rs:151-162` |
| 浏览器且 CDP 端口可达 | 优先 CDP（在 native.js 里最先判断） | CDP `Input.dispatchMouseEvent` / `Input.insertText` / `Input.dispatchKeyEvent` | **否（页面内合成事件）** | **否** | `native.js:193,217,219-220,229`；`cdp.js:191-255`；`cdp-dom.js:36-92` |

> **核心洞察**：23:03 的并行修改把“单击左键”后台化了，但**用户说一句话“帮我在这个输入框填 XXX 并点提交”时，点击按钮那一下没动鼠标，紧接着 `type`（12 字符一批）和 `key` 却走了 `physical_type` / `physical_key` 抢全局键盘鼠标**！这才是用户强烈感觉“他抢我鼠标/键盘、跟我冲突”的最直接来源。

### 4.3 为什么页面“像卡死点不动”的 6 个真实原因（不只是鼠标被抢）

1. **XAML 后台能力缺口**：XAML 上点了按钮打开下拉框/菜单后，后续按 `Down/Enter/Esc` 走后台 `key` 会直接报 `needs-focus`；`scroll` 在 XAML 也 `needs-focus`（`input/mod.rs:158`）。动作链半路失败 → 模型换路线重试 → 偶尔又触发 physical → 看起来像卡死乱点。
2. **PostMessage 被静默丢弃且返回 `effect:"unknown"`**：自绘/DirectX/Chromium 客户区不吃 `WM_MOUSE*` 消息；cua 源码也有专门的“窗口类静默丢弃矩阵”。本仓库 `router_input.rs:150-154` 对 background 一律返回 `effect:"unknown"`，无法区分“PostMessage 送达但控件忽略”和“MSAA 真生效”。
3. **模态弹窗/新窗口截胡**：点击按钮后弹出的确认框是**新 HWND**（甚至属于同一 pid 但窗口类变了），后续针对旧窗口句柄或旧坐标的点击自然无效；本仓库 `step.js:53-54` 优先取 `lastWindow/windows` 缓存几何，若窗口位置变了未刷新 `window` 几何，点就会落到旧位置。
4. **遮挡/最小化/UIPI 完整性级别**：目标窗最小化、被全屏窗口挡住（`input/mod.rs:53-67` 只把 `covered` 附注在回复里，照样往被遮挡 HWND 发消息），或目标是管理员权限（elevated）进程而 helper 是 medium 完整性，UIPI 直接拦掉 `PostMessage`。高风险应用（终端、密码管理器）在 `brief_focus.rs:25-38` 与 `approvals.js:16-25` 也会被明确拒绝（这是正确的安全行为，但错误文案必须清晰回传给语音播报）。
5. **并发锁互相卡死**：`brief_focus` 持**全局独占 `GATE.exclusive()`**；按进程手势锁 `gestures.with(pid)` 本身合理，但全局独占 GATE 会把另一个 app 正在跑的后台 PostMessage 也卡住。此外 `runs.js:111-112` 限制 HUD 同时只有 1 个 active run——用户一边让 A 任务干活、一边说个新任务，旧任务直接被 `prev.stop()` 停掉，用户视角也是“刚刚还在干的任务突然卡死停了”。
6. **默认浏览器 CDP 未连通**：`cdp.js:136-156` 只探测 loopback 调试端口（未读 `DevToolsActivePort` 文件或进程命令行 `--remote-debugging-port`），用户日常双击打开的 Chrome/Edge 没有调试端口 → CDP 通道形同虚设 → 全部掉进 `brief_focus` 或坐标路线。

### 4.4 为什么“语音控制时看不到虚拟鼠标”的精确断点（已剔除误传，核实当前文件）

已排除误传：`CursorCompanion.cs` 全 57 行**没有**任何“用户鼠标靠近 48 DIP 就隐藏”的逻辑，也不会调用 `SetCursorPos` 移动物理鼠标。真实断点按概率排序：

| # | 断点 | 精确文件:行号 | 影响 |
|---|---|---|---|
| 1 | **早期语音 `open` / `undo` 不发 `step`** | `src/agent/early.js:88-100`（open 只 `rt.run` + label）、`:113-122`（undo） | 用户最常用来试的第一句话就是“打开 XX”，这条路径光标完全不出现/不动 |
| 2 | **空闲 3.5 s 自动销毁光标** | `app-win/src/codeSkydive.Win/CommandBar/HudWindow.Wire.cs:11`（`Model.IsBusy ? 10.0 : 3.5`）；`AgentCursorWindow.cs:157-165` 到期 `Dispose`；`gaps.md:165,181` S2 / R9‑1 | 模型思考、网络等待、页面加载稍慢超过 3.5 s（或非 busy 窗口期），光标就没了；5 秒截图自然看不到 |
| 3 | **`type/key/scroll` 步骤点传 `null`** | `src/engine.js:121`（`on("type", null, ...)`）、`:123`（`on("key", null, ...)`）、`:127`（scroll 目标非坐标时 point 也可为空）→ `AgentCursorWindow.cs:113-119` | `point` 为 null 时首次显示落在物理光标旁 `(+36,+36)`，若 `hasTarget=false` 连 `PulseClick`（`:154`）都不触发 |
| 4 | **预滑行时间不匹配** | `src/engine.js:111` 固定 `setTimeout 95 ms`；`run-tools.js:237` 固定 `120 ms`；而 C# `AgentCursorWindow.cs:25` `GlideDurationSec = 0.17`（170 ms） | 动作在光标滑行完成前就执行，视觉上“手比光标先动”，用户觉得光标没在点那个地方 |
| 5 | **直接 native 工具与预览光标混肴** | `run-tools.js:140` `p.native` 走 `runNativeTool` 不 emit `step`；`CursorCompanion.Preview()`（`CursorCompanion.cs:37-48`）只由 `HudWindow.Preview.cs` 预览按钮触发 | 部分工具点击不发光标；用户在设置里看到的“演示六光标”不是实时语音 run 的光标 |
| 6 | **跨屏/窗口几何未绑定导致落点跑偏** | `src/step.js:53-57` 依赖 `lastWindow/windows/windowFrame`；`AgentClient.cs:276-289` `ParsePoint` 兜底取 `window_frame` 中心 | 若未观察/窗口未绑定，`point` 缺失或换算屏外负坐标；多显示器副屏为负坐标时若被错误 clamp 到 0 就会飞到主屏角落 |
| 7 | **槽位与外部事件串扰** | `CursorCompanion.cs:23` `slot = cursors.Count`（移除后再创建会复用已存在的 slot 号，导致两个光标初始偏移重叠）；`HudModel.Events.cs:22-34` 非本 run 的 foreign `step` 也会触发 `Follow` | 多 agent/多 MCP 客户端并发时多个光标叠在一个位置或互相抢点 |

### 4.5 macOS 是怎么做到多光标 + 不抢物理鼠标的（对照借鉴）

来源：lane8 对 `native/`（macOS helper）与 `app/` Swift 源码的只读解剖（具体文件:行号见 `lane8-macos-cursor.md`）。

- **视觉层与输入层彻底解耦**：`CursorCompanion.swift` 为每个 agent 建一个独立 `NSPanel`：`ignoresMouseEvents = true`（点击穿透）、`.statusBar` 层级、跨 Space 显示、不抢 key/main 状态，只画 22×23 pt 圆角三角指针 + 11 pt 名牌，0.28 s easeInEaseOut 滑行；真实鼠标全程不动。
- **真实输入走“投递给指定进程”而不是“投递给全局硬件队列”**：
  - 鼠标：`NSEvent.mouseEvent` → `CGEvent.postToPid(pid)`（部分字段/私有 SkyLight `SLEventPostToPid` 给 Electron），事件直接进入目标进程的事件队列，由 AppKit/Chromium 自己正常派发——不需要目标窗口在最前，也不会改变全局光标位置。
  - 控件：优先 `AXUIElementPerformAction(pidElement, kAXPressAction)`（以及 `AXShowMenu`/`AXConfirm`）。
  - 键盘：`CGEvent(keyboardEventSource:virtualKey:keyDown:)` 定向 post 给目标 pid，Unicode 文本用 `keyboardSetUnicodeString` 直接附带字符串（绕过键盘布局限制，中英文都准）；中文/长文本再叠加 AX `AXSelectedText` 写入或临时剪贴板 `Cmd‑V` 兜底。
- **并发控制**：底层 `InputGate`（读写锁：后台共享读锁、物理独占写锁）+ `GestureLocks`（**按目标 `pid` 串行整段鼠标手势**，不同 pid 完全并行）；Node 服务层 `src/lanes.js` 按 app lane 并发分发。
- **为什么 Windows 不能直接照抄 `PostMessage` 就以为等价于 `postToPid`**：macOS `postToPid` 把事件投进目标进程自己的事件源，AppKit 会按正常流程做 hit‑test、改内部焦点、分发 keyDown；而 Windows `PostMessage(WM_KEYDOWN/WM_LBUTTONDOWN)` 只塞进线程消息队列，绕过系统 `SendInput` 的键盘焦点管理和输入法（IME），Chromium/XAML 对合成鼠标消息常常直接忽略。因此 Windows 上最接近 macOS `postToPid` 体验的组合是：
  - **浏览器网页**：CDP `Input.dispatchMouseEvent` / `Input.dispatchKeyEvent` / `Input.insertText`（Chromium 内部走正常输入管线且支持后台标签/非前台窗口，配合页面 DOM 光标层可视）；
  - **原生控件**：MSAA / 部分无前台副作用的 UIA 属性或模式 + Win32 `WM_CHAR` / 消息（按窗口类白名单），不行才进物理兜底。

---

## 5. P0 立即改造方案（精确到文件 + 行号 + 函数；不改仓库，仅实施蓝图）

> 实施纪律提醒（遵循仓库 `AGENTS.md`）：
> - 代码文件目标 ≤200 行、硬上限 300 行；提交需带 `Changes:`、`Validation:`、`Impact:`、`Traceability:` 段落，只 stage 明确路径（当前有其他并行 lane 工作，严禁 `git add .` 或覆盖他人改动！）。
> - `npm test` 单元测试用 fake + port 0，可随时并行跑；**任何 live 测试或驱动真实 App 的验证必须走 `codeskydive queue`**（Windows 下确认有对应队列支持，不要绕过队列同时抢用户鼠标）。
> - 下表行号基于 23:20 快照，修改前务必先 `Read` 目标函数确认并行 lane 没有再次改动。

### P0‑1（最高优先，半小时级）：把 `type / key / drag / scroll` 的 `route` 打通到后台，堵住“打字抢鼠标”的最大漏洞

| 文件:行号 | 函数/位置 | 精确改法（方案） |
|---|---|---|
| `src/executor/native.js:217` | `async type(app, text)` | 签名改 `async type(app, text, opts = {})`：CDP 成功仍直接返回；原生分支组 `{ app, text, ...(opts.route && { route: opts.route }), ...(opts.method && { method: opts.method }), ... }`，并允许显式 `opts.route = "background"` 优先于物理。 |
| `src/executor/native.js:219` | `async key(app, key, repeat)` | 签名改 `async key(app, key, repeat, opts = {})`：`this.op("key", { app, key, ...(repeat > 1 && { repeat }), ...(opts.route && { route: opts.route }) })`。注意保留 `:219` 中 `keyAfterFrontClick` 的 canvasClick 条件只在显式物理路线触发（后台 key 失败不能自动补一个前台物理点击！）。 |
| `src/executor/native.js:220,229` | `drag` / `scroll` | `scroll` 增加第 5 参 `opts = {}` 并透传 `...(opts.route && { route: opts.route })`；`drag` 保持 `route` 透传。 |
| `src/engine.js:53-66` | `Engine.typeText(app, text, signal, opts = {})` 及 `:121` 调用 | 内部 `this.x.type(app, chunk, opts)` 透传 `route`；`:121` 调用改为 `this.typeText(app, step.type, sig, { route: stepRoute(step, "background") })`。同时保留 12 字符分块中断能力（对应 Skydive `LiveTyping` 打断只停剩余字节、不重发已落字部分）。 |
| `src/engine.js:123` 与 `src/keyrepeat.js:7-16` | `pressKey` | `pressKey(x, app, key, repeat, signal, opts = {})` 把 `opts` 传给所有 `x.key(...)` 调用；`engine.js:123` 传 `{ route: "background" }`（或 `step.route`）。 |
| `src/engine.js:116` | click `route` 选择 | 把 `(step.modifiers || step.option != null) ? "auto" : (process.env.CODESKYDIVE_CLICK_ROUTE || "background")` 改为：默认 `"background"`（让 Rust 在 background 内部用 `post.rs` 的 `with_mods` 处理修饰键、处理不了再返回 `needs-focus` 由上层显式决策），仅 `process.env.CODESKYDIVE_CLICK_ROUTE === "auto"` 时回旧行为。 |
| `native-win/src/win/router_input.rs:77,98,108` | `run_input` 对 drag/type/key 的 `route` 读取 | 把 `str_of(req, "route").unwrap_or("auto")` 改成优先按新参数 `background_preferred` 或把缺省值对齐 `"background"`（如果担心影响外部 MCP 直接 `act` 不传 route 的旧行为，可让 Node 保证 100% 显式传 route，同时给 Rust 新增显式 `"preferred"` 路由语义）。 |
| `src/agent/run-tools.js:85` | `focusApp` | **保留** 23:03 的非干扰默认（observe/click/scroll 跳过 `focusSession`），并将跳过范围扩展到**非 physical 路线的 type/key**（防止 `kind==="type"` 走到 `focusSession("touch")` 仍切前台）。 |

**预期收益**：一次语音“在搜索框输入 XXX 然后回车”不再在点击与打字之间来回切换全局光标和前台窗口。

### P0‑2（Rust 路由核心）：统一“后台优先路由阶梯”，消除强制 `verified:false` 与物理默认 `auto`

| 文件:行号 | 函数 | 精确改法（方案） |
|---|---|---|
| `native-win/src/win/router_input.rs:50-68` `input_held` | `route` 与 `persistent` | 新增内部路由 `"preferred"`（或改 `"auto"` 语义）：`persistent` 只对真正会持前台物理会话的路线（`"physical"`，以及真正走 physical 的 `"auto"`）为 true；只要走的是 `post`/`msaa`/`cdp` 子路线，即便中途尝试 UIA pattern 触发了前台漂移，也在 `:60-63` 现有 `focus::snapshot()`/`focus::restore` 逻辑里恢复。 |
| `native-win/src/win/router_input.rs:142-159` `click` | `"background"` 分支 | 改为显式梯次并在回复里写真实 `via`：<br>① 若 target 为数字 UIA 索引：先走非前台 UIA/MSAA 属性校验；<br>② 表面 Message → `post::click`（修饰键用 `with_mods`，`post.rs:28-52`）；XAML → `msaa::click`；Chromium → 不在 Rust 内部先做 brief_focus，而是先返回结构化 `err_kind:"needs-cdp-or-fallback"` 给 Node（或按顺序在 Rust 内尝试非焦点 fallback）；<br>③ 后台模式遇到无法后台完成的动作，返回结构化 `needs_focus: true` + 原因，**不要默默掉进 `physical_click`**。物理回退只能由 Node 上层在策略允许时显式请求。 |
| `native-win/src/win/router_input.rs:150-154` | 强制 `verified:false, effect:"unknown"` | **删掉无差别覆盖**。`post::click` 检查每个 `PostMessageW` 返回值（Win32 `PostMessage` 返回 FALSE 代表窗口已销毁或无效，可直接报失败），成功后设 `via:"postmessage"`，`effect` 交给上层轻量验证；MSAA 路径用 `msaa::click` 内部读回选择/默认动作结果并透传（`mod.rs` 不要吞掉子层详情）。效果验证复用 `input/verify.rs:18-34` 的区域 luma 签名或 UIA readback，而不是盲写 unknown。 |
| `native-win/src/win/router_input.rs:263-275` `uia_invoke` | UIA Pattern 前台恢复 | 在 `Invoke`/`Select`（以及后续补的 `Toggle`/`Value`）前后加 `focus::snapshot()`（`focus.rs:19-29`）与 `focus::restore`（`focus.rs:51-81`）；回复里附 `focusRestored: true` 与 `via:"uia-invoke"` 等字段。`uia_click_point`（`:199-224`）/`uia_click_element`（`:182-197`）同样接入。 |
| `native-win/src/input/mod.rs:164-204` | `type_text` / `key` 的 XAML 分支 | XAML 无修饰字符继续 `WM_CHAR`；`Return/Tab/Escape` 等导航键后台无法可靠落地时，明确返回 `needs_focus` 和具体 key 名（Node 收到后优先尝试 CDP `Input.dispatchKeyEvent` 或局部后台 `WM_KEYDOWN` 到 `focus_of(hwnd)` 子句柄——`surface.rs:93-111` 已有 `focus_of` 可找真正持有焦点的子 HWND，不要只发给顶层 CoreWindow！）。 |

**重点补强（低成本高命中）**：`input/mod.rs` 后台键盘消息目前发给顶层窗或固定窗句柄；建议改为先通过 `focus_of`（或 `GetGUIThreadInfo` 的 `hwndFocus`）找到目标 GUI 线程内**当前真正拥有键盘焦点的子 HWND/句柄**再 `PostMessageW`——这是经典 Win32 后台 `PostMessage` 对 RichEdit/CEF/复合窗口“打字打不进”的最常见解法。

### P0‑3（Chromium / Electron 攻坚）：让 CDP 真能用起来，把 `brief_focus` 从“常规后台”降为“最后授权兜底”

| 文件:行号 | 函数 | 精确改法（方案） |
|---|---|---|
| `src/executor/cdp.js:136-156` | `resolvePort` | ① 除固定端口扫描 `/json/version` 外，读取目标浏览器用户数据目录下的 `DevToolsActivePort` 文件第一行端口号；② 用 `wmic`/PowerShell CIM 或 Node 原生读取目标浏览器进程命令行，若已带 `--remote-debugging-port=N` 直接试 `N`；③ **绝不为了 CDP 自动杀掉或重启用户正在用的浏览器**（保持仓库契约“不重启浏览器、失败不阻断回退”）。 |
| `src/executor/cdp-dom.js:36-46` 与 `cdp.js:209-223` | 元素解析与鼠标事件 | ① 矩形解析 `Runtime.evaluate` 支持 iframe 遍历（对应官方 BrowserToolset 多 frame 支持），返回坐标统一转 CSS px 并按页面 `devicePixelRatio` 处理；② `Input.dispatchMouseEvent` 补全 `buttons` 状态、clickCount 与滚轮 `deltaX/deltaY`；③ CDP 点击成功回复中带上 `{via:"cdp", x, y}`（屏幕 CSS→屏幕坐标的落点）供 Node 发虚拟光标事件。 |
| `native-win/src/input/brief_focus.rs:75-121` | `run_brief` | ① 进入前调 `GetLastInputInfo`：若距用户最后一次真实键鼠输入 **< 800 ms**，先短暂轮询让位（最多 1.5 s），仍活跃则返回 `user_busy` 而不是硬抢；② 把固定 `sleep(60ms)` 改为每 5 ms 轮询 `GetForegroundWindow()==target`（命中即走，上限 50 ms），把执行后固定 `sleep(50ms)` + `SetCursorPos` 后 `sleep(20ms)` 压到最小必要值；③ 将独占 `GATE.exclusive()` 缩小到只包住“改变前台与光标的几十毫秒核心段”，不要把鼠标恢复 sleep 都放在独占锁里；④ 回复中显式标 `via:"brief-focus", movedPhysicalCursor: true`，供上层决定是否可接受及驱动虚拟光标位置。 |

### P0‑4（虚拟光标“看得见、提前指、不早退”）：事件与 C# 分层窗最小修改

| 文件:行号 | 位置 | 精确改法（方案） |
|---|---|---|
| `src/agent/early.js:88-100,113-122` | `open(action)` / `undo()` | 在开始执行前通过 `rt.onStep?.({ type:"step", run_id: action.runId, app: action.app, action: "open", point: null, label: `打开 ${appLabel}`, agent:"Skydive", agent_id:"planner:early" })`（或 `rt.publish` 统一入口）发事件；有目标窗口后补发目标窗口中心点 `step`，让光标飞到刚打开的窗口上。 |
| `src/agent/run-tools.js:140` | `p.native`（`runNativeTool`） | 调用前后若 args 包含 `target`/`point` 或已知 app，发对应 `step` 事件（`point` 从 `resolveStep` 解析，避免为打字类 native 工具传 null）。 |
| `src/engine.js:105-127` | `on` 回调与 type/key/scroll | ① `type`/`key` 调用 `on` 时把当前目标窗口中心或当前焦点元素 UIA 中心作为 `point`（可在 Rust 侧提供轻量 `focus_point(app)` 或直接传窗口中心避免额外 IPC），保证打字也有光标脉冲落点；② 预滑行不再写死 `95 ms`：Node 根据目标点与上一次发送的虚拟光标位置的距离 `D` 计算期望滑行时长 `T = clamp(80 + 0.12*D, 100, 240)` ms，发 `step` 后 sleep `min(T, 240)`，且如果距离 < 40 px（光标已经在附近）直接 **0 ms 等待立即执行**。 |
| `app-win/src/codeSkydive.Win/CommandBar/HudWindow.Wire.cs:11` | `idleTimeoutSec` | 改为运行期间统一给 **15.0 s**（只要 `Model.IsBusy` 或 run 未结束就不销毁；非 run 的零星 MCP step 可给 8.0 s），run 结束统一交给 `:22` 已有的 `Model.RunEnded` 在 **1.8 s** 后优雅淡出销毁。彻底解决模型思考 4 秒光标就消失、`gaps.md` R9‑1 “5 秒截图看不到光标”。 |
| `app-win/src/codeSkydive.Win/Companion/CursorCompanion.cs:19-29` 与 `HudModel.Events.cs:34` | 多光标 id / slot 与 foreign 事件 | ① `CursorCompanion` 新增空闲 slot 分配（从 0 起找未被其他存活光标占用的最小 slot，而不是 `cursors.Count`），消除 slot 碰撞；② `HudModel.Events.cs` 对非当前前台 run 的 `foreignRuns` step（`:22-33` 已识别 foreign）是否移动 companion 加策略开关（默认本机用户只关心当前任务光标，或仅当 point 距离当前光标 < 300 px 才合并移动，避免多客户端互相拉扯一个光标）。 |
| `app-win/src/codeSkydive.Win/Companion/AgentCursorWindow.cs:102-105,117-118` | 截图排除策略与 DPI 偏移 | ① `:117-118` 物理光标旁初始偏移乘以 `scale`（按物理光标所在显示器 `MonitorDpiAt`）；② **截图排除决策**：如果希望用户截图/录屏能展示 AI 光标（用户明确要求“看得见虚拟鼠标”，且 OpenAI 的 Skydive 叠加层也是对用户可见的），保持**不设** `WDA_EXCLUDEFROMCAPTURE`；如果担心 AI 自己的视觉模型截图里看到自家光标造成干扰，正确做法是给光标 HWND 设 `WDA_EXCLUDEFROMCAPTURE` 只排除系统合成截图、但 Windows 11 24H2+ 部分截屏 API 对 WDA 的行为不同，**更稳妥的做法是让 Rust `native-win` 的截图捕获在截图时排除或遮挡自家已知光标 HWND 矩形**（或者不遮挡，因为 cua / Self-Operating Computer 都实测带光标截图没影响）。建议：默认**保留截图可见**，运行一轮对照测试确认模型定位不受影响。 |

### P0‑5（安全底线，必须补）：全局 Esc 中止与物理鼠标优先接管

| 文件:行号 | 位置 | 精确改法（方案） |
|---|---|---|
| 新建 `app-win/src/codeSkydive.Win/CommandBar/StopKeyMonitor.cs`（或扩展 `VoiceKeyMonitor.cs:75-101`） | 低级键盘钩子 `WH_KEYBOARD_LL` | 完全仿照 `VoiceKeyMonitor.cs` 的线程消息循环与 `LLKHF_INJECTED` 过滤（`:89`，防止拦截我们自己合成的按键）：监听 `VK_ESCAPE` keydown，触发回调给 `HudModel`；支持配置“单击 Esc”或“1 s 内双击 Esc”停止（对应 Skydive 官方 1 s 内双击 Esc 停止规范）。回调中若 `Model.IsBusy` 或 run 活跃则调用 `Model.Stop()` → `AgentClient.StopAsync`（`AgentClient.cs:126-134` → `/agent/stop`）。注意钩子在后台线程跑，必须 `DispatcherQueue.TryEnqueue` 回 UI 线程。挂载点：`HudWindow.cs:90-91`（与 `voiceKey` 同生命周期管理）。 |
| 同上或同文件新增 `WH_MOUSE_LL`（策略受控） | 物理鼠标接管 | **不要**监听任何鼠标移动都停 agent（因为我们要让用户边干自己的边看 AI 干活！）。规则设为：**仅当 agent 执行物理兜底输入（或 `brief_focus`）期间**，检测到非 `LLMHF_INJECTED` 的真实鼠标按键按下、或光标跳变距离 > 200 px 时立即 `Stop()`；平时纯后台运行期间，用户移动鼠标完全不打扰 AI，只有用户**左键点击了 agent 正在操作的同一目标 HWND 区域**或按 Esc/双击 Esc 时才接管暂停该动作。 |
| `native-win/src/input/mod.rs` `reset`（`:229-231`）与 `foreground.rs` | 中断释放 | 确认 `run.stop()` 触发 AbortSignal 时 Node 也会发一次轻量 `reset`/`modifiers_up`（若 native 正在物理按住修饰键），避免用户按 Esc 停止后 Shift/Ctrl 卡在按下状态（对应 Skydive `HeldInputRelease`）。 |

### P0‑6（坐标防漂移与防陈旧快照点错）：执行前守卫与批量白名单

| 文件:行号 | 位置 | 精确改法（方案） |
|---|---|---|
| `native-win/src/win/router_input.rs:118-141` | `click` 的 `captureId` / bounds 检查 | 对所有带 `capture_id`/`token` 的坐标与 mark 点击，执行前核验：① 当前窗口 `pid`/顶层 HWND 与捕获时一致；② 当前窗口 `bounds`（宽高与位置）相对捕获时位移 ≤ 4 px、尺寸差 ≤ 2 px，超差返回结构化 `stale_window_bounds`（Node 收到后自动触发一次轻量重观察，不让模型盲猜）；③ `captureId` 在 helper 最近缓存中存在（参照 Codex `screenshotId` 缓存守卫）。 |
| `native-win/src/win/router_input.rs:127-133` | 数字 `target`（UIA 索引） | 当前 `router_input.rs:127-133` 对数字索引直接查缓存 `u.element_for(...)` 然后用 `input::click_element`；应补上元素 `IsEnabled`/`IsOffscreen` 与 `BoundingRectangle` 非空且未大幅移动的检查，并在回复里带 `element_name` 供日志与光标名牌显示。 |
| `src/agent/run-tools.js:214-243` `clickMarkCall` | mark `bbox` 原点 | 复核 `:230-233` `c`（`m.center`/`m.bbox`）到底是**帧内容相对坐标**还是**窗口源图坐标**：对照 `gaps.md:233-234`（`bbox_content` 未减窗口原点导致框偏移）确保 `cropOrigin` 与 `crw/cw` 不重复缩放。补一个单元测试（用 fake frame 200×100 + cropOrigin [30,20]，验证反算屏幕点精确误差 ≤ 1 px）。 |
| `src/agent/pacing.js:34-40` | `batchBlockReason` | 当前第 39 行把所有非键盘步骤全拒了，导致 `isBlindClick`（`:30`）与 `MAX_BATCH_CLICKS`（`:46`）成为事实死代码。改为：非盲的、绑定同一 `captureId` 的 `mark` 或 `element` 左键无修饰点击允许进入 ≤ **2 步**的小批次（`MAX_BATCH_CLICKS = 2`），执行前在 Rust 侧预检所有目标 bounds 未变，**任何一步失败立即中断批次并把当前状态回模型**；裸坐标盲点击、destructive key（`Enter`/`Delete`/`Backspace`/`Ctrl+A`）保持单独执行。 |

---

## 6. P1 短期落地方案（1–2 周，追平第一梯队速度）

### 6.1 感知与延迟（把“看屏幕”从模型往返里剥离）

| 方向 | 精确落点（文件/模块）与做法 | 参考来源 |
|---|---|---|
| **常驻最新帧缓存（免临时截图 RTT）** | Rust `native-win` 为目标 HWND 维护按需 WGC（Windows Graphics Capture）捕获会话或轻量 100–200 ms 帧缓存（Codex Windows helper 逆向同样用 WGC + D3D11 常驻 capture session 与缓存池）；每帧记录 `capturedAt` 与 `frameSeq`。Node `src/executor/native/frame-ops.js` `capture`/`observeFrame` 先取缓存：若帧年龄 < 60 ms 直接复用；否则抓最新帧。模型发 `screenshot` 或动作批结束时**不再临时发起一次完整截图往返**。 | Codex helper WGC 缓存（https://www.echovic.com/blog/ai/chatgpt-computer-use-plugin-security-analysis/ ）；Skydive 持续桌面流（https://openai.com/index/meet-skydive/ ） |
| **动作后“稳定即走”替代固定 sleep** | Node `src/vision/computer-use.js` 与 `src/engine.js` 已有 `settle: true` 注释（“adaptive pixel-settle early stop is the executor's job”）：点击后先等 **80–120 ms**（比 Claude 建议的 200–500 ms 更激进，因我们有本地帧缓存），然后对目标窗口 ROI 连续取 2 小帧做 luma/hash 差分，稳定即立刻继续，最长封顶 **450 ms**（动画/加载未完成时让模型看当前帧决策，不死等）。 | Claude 工程实践（lane2 §6.2）+ 本地 `settle` 设计 |
| **Windows 截图编码改 JPEG Q80 / 分辨率对齐模型** | `src/agent/shots.js`（当前 `SHOT_WIDTH = 1280`、Windows 分支 `encodeShot` 走 `scalePng` PNG）：改为由 Rust helper 直接输出 **JPEG（quality 80）**，对 OpenAI 视觉模型缩到 **1440×900**（16:10）或保持 16:9 的 1600×900，回传截图参数配 `detail:"original"`。JPEG Q80 的字节数通常是同尺寸 PNG 的 1/4～1/8，上传与 base64 编码都快得多。 | OpenAI 菜谱 1440×900/1600×900；Anthropic 建议 PNG 或 JPEG 压缩大图 |
| **本地快路径阶梯定位** | 统一收敛到 `src/executor/web-route.js` / `src/local/cascade`（参考 lane4/5 现状）：`① CDP DOM（已连接浏览器）→ ② UIA/MSAA 文本与角色匹配（`text-match.js`）→ ③ 当前帧已有 SoM mark 标签匹配 → ④ 裁剪放大候选区后小模型 grounding → ⑤ 全图 VLM grounding 兜底`。小模型仅做“坐标翻译”时用 0–1000 固定输出契约并经过 `coords.js` 换算。 | OS‑Atlas / UI‑TARS 分层架构；UFO `CONTROL_LIST` |
| **裁剪放大（zoom）与小目标自救** | 仓库已有 `src/local/zoom-in.js`（lane5 已核）：把它正式接入 `click` 失败/低置信回退链——当目标 bbox 面积小于帧面积 **0.3%**（或宽度 < 24 px）且前一次点击坐标偏差大时，按候选区中心外扩 2.5 倍边距裁剪放大 1–2 级再做一次 grounding，映射回原图坐标（注意 `coords.js` 的 cropOrigin 与 `postZoom` 映射，保证模型仍只需理解一种坐标系）。 | Anthropic 官方 `zoom` 有效（整屏网格/分块无效）；ScreenSeekeR 18.9%→48.1% |

### 6.2 规划、批处理与提示词（不改模型也能省 30–50% 往返）

| 方向 | 精确落点与做法 | 参考来源 |
|---|---|---|
| **模型专属批处理适配器（统一内部 `steps`，出口按模型翻译）** | 在 `src/vision/computer-use.js` 的 `parseComputerCalls` 旁扩展统一内部批结构，出口按 provider 分流：<br>• **OpenAI GA**：合批成单个 `computer` 工具的 `computer_call.actions[]`（如 `type` + `click`），一批执行完回一张 `detail:"original"` 截图，`previous_response_id` 续接；只发 `status:"completed"` 的完整 call。<br>• **Anthropic**：转成同一 assistant 消息里多个成员 `tool_use` block（每个 block 带 `toolset_name:"computer"`），宿主**串行**执行、首败即停、**每个 block 都必须回 `tool_result`**（失败的 `is_error:true`，后续未跑的回 `"Not executed: an earlier computer action in this turn failed."`），批次末尾附一张最新截图。<br>• **Gemini**：转成多个 `function_call` step 并按官方回传每个 `function_result`（文本含最新 `url`）；若带 `safety_decision.require_confirmation` 先弹确认、用户批准后在 `function_result.response` 写 `safety_acknowledgement` 并**重截最新屏**。<br>• **内置 planner（`src/agent/`）**：修 `pacing.js` 白名单（见 P0‑6），允许“已定位 mark/element 点击 + 输入”组合小批执行。 | https://developers.openai.com/api/docs/guides/tools-computer-use ；https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool ；https://ai.google.dev/gemini-api/docs/computer-use |
| **提示词与消息内容顺序** | 在 `src/agent/settings.js` `systemPrompt` 与各 provider prompt 模板加入 Anthropic 官方实测有效的英文句：<br>① **文先图后**：任何带截图的消息都先放文本指令再放 image block。<br>② 批次收尾自检：`"End each group of actions with a screenshot so you can verify the result before continuing. State in one sentence what the screenshot shows and whether the step succeeded."`<br>③ 位置化与小目标：`"Describe targets with position and visual attributes (e.g. 'the blue Submit button at the bottom-right of the form'), not just a bare label. Prefer keyboard shortcuts or Tab navigation for dropdowns and tiny controls."`<br>④ 坐标漂移防范：告诉模型“坐标必须基于最近一次返回截图的像素尺寸”，配合本地 token 换算双保险。 | https://claude.com/blog/best-practices-for-computer-and-browser-use-with-claude |
| **推理档位与模型路由** | 机械点击/表单填充把 planner 的思考档位降到 `low`/`medium`（OpenAI `reasoning:{effort:"low"}`；Anthropic 4.6 默认 `medium`，Opus 4.7 默认 `high` 可在纯机械步压到 `medium`）；复杂布局理解/找错原因时临时升档。不同 app 的点击动作在 `src/agent/loop.js:178` 现有流式 `onToolCall` 派发上继续保留跨 app 并行，但**同一 HWND 内动作必须严格按序串行**。 | OpenAI `tools-computer-use`；Anthropic best practices；UI‑TARS 规划分离 |
| **过期动作取消与 `steeringRevision`（对齐 Skydive）** | 在 `src/agent/loop.js`：`steer(text)`（`loop.js:91-93`）入队用户新话时递增 `this.steeringRevision`；每个 tool call 生成时记录 `createdSteeringRevision`；`RunToolbox.exec` 在真正调用 `rt.run` 下发 native 动作前检查版本是否仍相等，若不相等直接返回 `"cancelled: superseded by user's new instruction"` 并把新指令附上下一轮上下文。目前 `loop.js:182` 的 `skipState` 只跳过了“收集 post‑state”，**没有阻止旧 tool call 动作本体继续执行**。 | Skydive `steeringRevision`/`stopGate`（Valen 静态符号 https://github.com/Valen-Team/open-skydive/blob/main/docs/observations.md ）；本地 `loop.js:166-186` |
| **历史截图滑窗与上下文瘦身** | `src/agent/loop.js:132` `pruneImageHistory(..., 3)` 保持最近 **3 张**（UI‑TARS SDK 用 5 张、Gemini 参考实现用 3 张，3–5 都在合理区间）；非最近截图轮次只保留动作与结果文本摘要，避免 20 步后 prompt 里塞几十张图导致 prefill 越来越慢。 | UI‑TARS `slice(-5)`；Gemini `MAX_RECENT_TURN_WITH_SCREENSHOTS=3` |
| **安全确认分层（快而不莽）** | 本地规则层（< 1 ms，同步）：读现有 `src/agent/approvals.js:16-25`、风险关键词与目标按钮文本（通过 mark label/UIA Name），**非高风险动作零 LLM 确认直接执行**；高风险动作（付款、发送、删除、账号权限、UAC、对外提交表单）只在**最终点击那一下**弹 HUD 内嵌确认卡（复用 `HudModel.Permission.cs`），支持预批准类别与超时自动拒绝。这样对齐 OpenAI “Confirm at the point of risk / Pre-approval”和 Skydive 两级同步探针，不把大模型安全审查塞进每一次普通点击热路径。 | https://deploymentsafety.openai.com/gpt-6-1-terra/skydive §10.4.2；https://developers.openai.com/api/docs/guides/tools-computer-use-integration |
| **长文本输入与中文输入提速** | 后台文本输入优先 `WM_CHAR`（Message）/ CDP `Input.insertText`（Chromium）；必须物理输入的中文/长文本（≥12 字符）走 `keyboard.rs:21-24` 已有的剪贴板粘贴，但给恢复旧剪贴板加上 `GetClipboardSequenceNumber` 校验：仅当剪贴板内容还是我们刚写进去的那段时才恢复原剪贴板，**防止覆盖用户在 agent 运行期间自己刚复制的新内容**。 | 本地 `keyboard.rs:91-101`；Skydive `LiveTyping.sentBytes` |

### 6.3 多任务并发锁粒度（从“单全局锁”改为三级细粒度锁）

结合 `trycua/cua` 按 session 隔离视觉状态、按窗口 Guard 隔离输入的做法（lane6 §6），以及本仓库 `native-win/src/lanes.rs` 与 `runs.js` 现状：

| 锁层级 | 设计 | 落地位置（精确文件） |
|---|---|---|
| **1. 视觉光标会话层** | 每个 `run_id` / `session` 拥有自己的 `RenderState`（位置、目标、进度、名牌、配色槽位），跨会话互不覆盖（对应 cua `overlay.rs` 从进程单例改 `RenderMap` 的教训）。UI 默认只聚焦展示当前主 run 光标，其他并发 run 光标以更小/半透明形态显示在各自目标旁，名牌标明 app 名。 | `CursorCompanion.cs`（字典 key 用 `agent_id` 稳定槽位而非 `cursors.Count`）；`HudModel.Events.cs:22-34` |
| **2. HWND / 进程输入手势串行锁** | 同一目标 HWND（或同一 `pid` 的键盘焦点域）的“click→type→key”完整原子序列串行执行，防止两个任务往同一窗口交替发消息导致焦点与文本串行错乱。不同 `pid` 的纯后台动作完全并行（共享读 GATE）。 | `native-win/src/lanes.rs` 已有 per‑process 手势锁，保留；把 `router_input.rs:42-47` 中**全局共享 GATE** 保持只约束后台共享资源，不要锁死不同 HWND 的独立队列。 |
| **3. 物理前台独占锁（只给物理兜底用）** | 只有真正调用 `SendInput` / `physical_*` / `brief_focus` 核心段时才获取物理写锁（且通过 `GATE.exclusive()` 或独立 `PHYSICAL_MUTEX`），拿到写锁后先查 `GetLastInputInfo` 确认用户最近 800 ms 未操作鼠标键盘才下发。**纯 PostMessage/MSAA/CDP 绝不拿物理写锁。** | `native-win/src/lanes.rs:4-5` 注释说明的独占门；`input/brief_focus.rs:81`；`router_input.rs:158` |
| **4. 区域矩形冲突检测（P1 进阶，可选）** | 当多个 agent 操作同一屏幕或相近区域（如拖拽/画布绘制）时，Node 层维护各活跃 run 当前操作的屏幕矩形 `(x,y,w,h)`：新动作矩形与进行中的拖拽/绘制矩形相交时排队或拒绝；普通按钮点按不强制矩形互斥（因为点按是瞬时的）。 | `src/engine.js` `plan()` 入口或 `run-tools.js` `plan` 封装 |
| **5. HUD RunManager 并发上限（按需放开）** | 若产品允许“后台 A 应用正在跑长任务，用户语音开 B 应用小任务”，需改 `src/agent/runs.js:98-112`：现在 `this.active` 单实例且 `prev.stop()` 会停旧任务。改为维护 `activeRuns` 集合 + 每 run 独立 `agent_id`；仅当新指令与旧 run 目标为**同一应用**且意图为 steer 时才合并进旧 run，不同应用的新任务作为并行 run 启动（前端 HUD 只把最新 run 作为主显示，其他 run 后台并行不互杀）。 | `src/agent/runs.js:98-137`（这是比改底层锁更影响用户“多任务并发”体感的关键） |

### 6.4 隔离桌面 / 第二会话（P2 备选，不作为快速方案）

- 如果用户未来要求“AI 在一个完全看不见摸不着的空间里跑任何软件，包括拖拽、玩游戏、画复杂画布”，唯一真正 100% 不干扰的方案是 **第二 Windows 登录会话 / 虚拟机 / 云桌面**（如 OmniTool / Bytebot / E2B 模式），用户通过 HUD 悬浮窗实时观看其屏幕流。
- 同会话 `CreateDesktopW` 隔离桌面（lane7 §8.4）虽然能实现独立输入桌面，但 UWP/WinUI 3 在非交互桌面渲染受限、跨桌面截图（WGC）支持有限、UAC 提权弹窗仍在 Secure Desktop 无法跨越，不建议作为近期 P0/P1 主线。当前主线应是 **P0 + P1 的后台消息/CDP/MSAA 为主、物理兜底让位用户**。

---

## 7. 视觉光标与新 Logo 适配方案（冰蓝/紫蓝玻璃四瓣花 + 中央深海军蓝圆角指针）

### 7.1 现状与可复用代码资产

- 本仓库 `design/concepts/d-wide-glass.svg` 与 `design/src/bloom.js` 已经包含玻璃四瓣花瓣与中央海军蓝指针的设计源（lane8 已核对）：花瓣 HSL 围绕 `215 / 245 / 275` 蓝紫玻璃、透明度约 `0.72`；中央指针渐变 `#22336A → #060B20`、光晕 `#9FB8FF`、径向高光 `#F2F6FF → #D0DDFF → #9DB8FF`。
- C# 侧 `app-win/src/codeSkydive.Win/Companion/` 现有渲染管线（`AgentCursorRenderer.cs` 离屏渲染 + `AgentCursorWindow.cs` `UpdateLayeredWindow`）完全可以承载新 Logo，**只需替换位图绘制素材与参数，不要推倒重写窗口层**（窗口层已做到 ClickThrough / NOACTIVATE / Topmost / Per‑Monitor DPI）。

### 7.2 推荐视觉与运动参数表（综合 lane6 cua 实测源码参数与 lane8 设计 token 调和）

| 参数 | 推荐值 | 依据与说明 |
|---|---|---|
| 指针尖点锚点 | 视觉 glyph 左上偏移 `(9, 9) DIP` 处为真实点击热点（与 `AgentCursorWindow.cs:124-125` `TipDipX/TipDipY` 一致） | 鼠标指针惯例是左上尖角指向目标；虚拟光标的尖点精确落在模型点击像素上 |
| 主体尺寸 | 指针本体高 **24–26 DIP**（约 26×28 DIP），外加光晕与四瓣花瓣的总画布约 **64×64 DIP**（花瓣环绕在指针外圈，不能挡住指针尖点） | 太小在 4K/200% 缩放下看不清；花瓣仅作品牌装饰环，绝不让花瓣外沿偏离目标点 |
| 指针配色 | 渐变填充 `#22336A`（顶部）→ `#060B20`（底部）；描边 `#FFFFFF`（浅背景 alpha 0.85 / 深背景 alpha 0.62，宽 0.75–1 pt）；外发光/光晕 `#9FB8FF`（opacity 0.55，模糊半径 6–8 DIP） | 取自 `design/src/bloom.js`；深海军蓝在亮白网页和深色代码编辑器上都有高对比度 |
| 花瓣配色 | 4 瓣绕中心指针均布，旋转对称：IceBlue `hsl(215, 88%, 78%)`、Violet `hsl(245, 88%, 78%)`、IceBlue2、VioletBlue `hsl(275, 88%, 78%)`；渐变过渡 `#3F8AF3` / `#3F4BF3` / `#5A3FEF`；alpha **0.55–0.72**（运行活跃 0.72，滑行中 0.85 显得凝实） | 贴合冰蓝/紫蓝玻璃质感；**花瓣不要随多 agent 变色**，保持统一品牌识别，多光标区分靠光环与名牌 |
| 名牌（Label） | 字体 11 pt SemiBold 白字，胶囊底色 `#14213D`（alpha 0.88）或当前 agent 主题色，圆角 10 DIP，内边距 X=8/Y=3.5，最大宽 **168 DIP**（24 字截断），位于指针右侧 `(26, 6) DIP` 随指针一起滑行 | 用户一眼知道“这是哪个 AI 在点哪个按钮”（label 用步骤描述/mark 名称，如“点击 确定”） |
| 移动曲线与时长 | 缓动 `cubic-bezier(0.25, 0.1, 0.25, 1)`（ease‑out 平滑收尾）；时长用 **加速版 Fitts 定律**：`T_ms = clamp(50 + 36 * log2(D_px / max(W_px, 20) + 1), 110, 300)` ms（D 为距离，W 为目标按钮宽度） | 调和来源：cua 源码用 Fitts `150+120*log2(D/W+1)` 钳 300–1000 ms（偏慢适合人看，不适合高速 AI）；我们既保留“目标越窄/距离越远移动越久”的物理直觉，又把上限压到 **300 ms**。距离 < 40 px 时直接 60–80 ms 微移 |
| 点击前停顿 | 光标到达目标点且静止后，**40–70 ms** 视觉悬停再下压（仅视觉延迟，实际物理输入可在视觉停顿后立即下发，二者用第 P0‑4 的动态预等待对齐） | 让人眼看清“指哪打哪”；WinCU 源码有 hover dwell，cua chip 有 0.1 s 等待 |
| 按下缩放与回弹 | 按下缩放到 **`scale = 0.91`**（收缩 9%，绕指针底部中心或尖点偏下锚点缩放），压下用 **50 ms**，抬起弹簧回弹 **180–220 ms** | **直接来自 cua 源码实测**：`PRESS 0.09`（收缩 9%）、进入 0.05 s、释放弹簧 0.22 s |
| 点击涟漪 | 圆环从半径 **12 DIP → 36 DIP**，时长 **0.36 s**，线宽 `2.5*(1−k)+0.8` pt，颜色 `#9FB8FF`（深色背景可加一圈 `#FFFFFF` 内环增强对比），透明度 `0.55 → 0`，曲线 `easeOutCubic` | 综合 cua `8→52px / 0.52s` 与 lane8 `14→30DIP / 0.32s`；现有 `PulseClick()` 已支持预烘焙帧序列播放（55 ms/帧），只需按此参数重烘焙 `pulseFrames` 并新增 `press` 帧 |
| 拖尾（可选，默认轻量开） | 仅在大距离移动（D > 300 px）时显示：长度 **0.15 s**、16 步、头宽 10 px 尾宽 2 px、alpha 0.30，冰蓝 `#9FB8FF` | 参考 cua 拖尾参数缩短减淡，避免屏幕花哨干扰用户办公 |
| 空闲保活与退场 | **运行期间不自动隐藏**（只要 run 还活着，空闲超时就给 15 s 兜底）；run 结束后名牌先淡出（0.4 s），光标停留 **1.4–1.8 s** 后整体 0.25 s 淡出消失（不再用非忙 3.5 s 中途销毁） | 解决 R9‑1 5 s 截图看不到光标，同时结束后不残留垃圾视觉 |
| 多光标区分色序（光环/名牌用，花瓣不变） | 首选冰蓝/蓝紫主题；被占用时按序回退：teal `(0.06,0.60,0.62)`、pink `(0.86,0.30,0.56)`、amber `(0.86,0.58,0.10)`、sky `(0.07,0.58,0.84)`、bronze、slate | 与 `CursorTint.cs` 现有回退机制对齐 |

### 7.3 关于 Logo 本体设计（图片2）的落地建议

- 用户提供的“图片2 是我们的 Logo”（冰蓝/紫蓝玻璃四瓣花 + 中央深海军蓝圆角三角指针）与 OpenAI Skydive 发布页的蓝色花瓣+中心指针品牌图形在视觉语言上同属“玻璃花瓣 + 指针”路线，但在**玻璃四瓣造型与冰蓝紫配色**上更有自身品牌特征。
- 要让 Logo 在**托盘图标（16/32 px）**与**屏幕虚拟光标（24–26 DIP）**两个极小尺寸下都清晰，建议为图标生成/导出时遵循三条设计规范：
  1. **小尺寸简化版（cursor/favicon 专用）**：四瓣花瓣减少玻璃高光碎纹，透明度提高到 0.78–0.85，中央深海军蓝指针适当加粗到占整体宽度的 **36–40%**，确保缩小到 32 px 时指针轮廓仍然锐利不糊在花瓣里。
  2. **光标与 App 图标分离**：App 图标/Logo 用完整四瓣花+指针居中的对称徽标；屏幕虚拟光标则用“指针为主体（尖点朝左上）+ 四瓣花瓣缩小装饰在指针后半部/尾部”的非对称光标形态（如果直接把正圆对称的四瓣花当鼠标指针，用户会找不到“尖点”在哪，感觉像一朵花在漂）。**这是最关键的一点**：Logo 徽标对称居中很美观，但光标必须有明确朝向的指针尖角作为落点，花瓣作为围绕指针尾部的品牌尾翼/光环。
  3. 若后续要生成正式新 Logo 图片文件，可用 `image_gen`/`image_edit` 以现有 `design/` SVG 为参考图，按上述 `bloom.js` 色值参数产出 SVG/PNG 资产（本调研 lane 按只读约束未生成或覆盖任何设计文件）。

---

## 8. 验收指标与测试计划（符合仓库只读/队列纪律）

实施完成后按仓库规则验证（本次调研未执行任何 live 测试）：

1. **单元测试（`npm test`，用 fake + temp dir + port 0，可并行）**：
   - `native.js` 路由透传单测：`type/app/key/drag/scroll` 在各种默认与显式参数下传给 native client 的 `route` 字段值正确（重点测默认 `background`、无 `keyAfterFrontClick` 意外物理补点）。
   - 坐标换算单测：覆盖 0–1000（Gemini/Qwen3）、像素（OpenAI/Claude）、smart_resize（Qwen2.5‑VL，factor=28 及非 28 倍数取整）、高 DPI（125%/150%）、副屏负坐标（如 `(-1920, 0)`）与 `cropOrigin` 非零裁剪帧，要求反算误差 **≤ 1–2 px**。
   - 批处理协议单测：模拟 Claude 一批 3 个 `tool_use`（第 2 个失败），验证第 3 个未执行且返回规定 `Not executed` 文案、所有 3 个 `tool_use_id` 都有 `tool_result` 且 `toolset_name` 正确；模拟 OpenAI `actions[]` 验证批后只回 1 张 `detail:"original"` 截图。
   - `pacing.js` 白名单单测：盲坐标点击仍拒绝批处理；同一 `captureId` 的非 destructive `mark` 点击允许 ≤2 步批。
2. **真机 live 验证（必须走 `codeskydive queue` 或手动择无人使用机器时段，严禁违反 AGENTS.md）**：
   - **不干扰基线（核心指标）**：在记事本/浏览器里让 agent 执行“打开记事本 → 输入 200 字中英文 → Ctrl+S 保存到指定文件”，用户在旁边同时用鼠标浏览另一个网页并打字：**用户光标全程 0 次被移动（记录 `GetCursorPos` 轨迹中由 agent 引起的位移 = 0）**，用户当前前台窗口没有被切走（记录 `foreground` 切换事件 = 0），文档内容 100% 正确无丢字无重复。
   - **Chromium 无 CDP 与有 CDP 两组对比**：默认 Chrome/Edge（未开调试端口）下记录 fallback 到 `brief_focus` 的次数；开启调试端口后 CDP 命中率目标 **> 95%**，`brief_focus` 命中率 < 5%。
   - **虚拟光标可见性**：语音说“打开相册”后 **< 300 ms** 屏幕出现玻璃虚拟光标并指向目标；连续 30 秒模型思考/加载期间光标不消失；每次点击在 `PulseClick` 时刻光标尖点距真实点击物理点偏差 **< 5 px**；用户自己鼠标在屏幕上移动不导致虚拟光标消失。
   - **Esc 中止**：agent 正在动作（非命令栏聚焦状态）时按 Esc，**< 150 ms** 停止所有后续动作且修饰键全部释放；连续按 3 次 Esc 无残留钩子或重复 Stop 异常。
   - **延迟基准**（本地热路径，不含模型 LLM 时间）：UIA/DOM 命中单步（截图→定位→后台执行→轻量回读）P50 **< 250 ms**、P95 **< 600 ms**；需要小模型 grounding 的单步 P50 **< 900 ms**。

---

## 9. 各赛道完整报告文件索引

| 赛道 | 绝对路径 | 大小/内容要点 |
|---|---|---|
| lane1 OpenAI Skydive / CUA | `docs/research/labs-2026-12-25/lane1-openai.md` | 官方 API 文档/公告/系统卡原文引文、三级坐标换算伪代码、参数算法大表、按 23:20 快照修订的 P0/P1 改造 |
| lane2 Anthropic Claude CU | `docs/research/labs-2026-12-25/lane2-anthropic.md` | 四代工具类型、1568/2576 像素与 token 上限、`get_scale_factor`/`compute_max_api_fit`、多 `tool_use` 批处理官方规则、可直接抄的英文提示词 |
| lane3 Google Gemini CU | `docs/research/labs-2026-12-25/lane3-google.md` | 新旧两代 action 全表、0–1000 归一化与官方 `int()` 公式、`safety_decision` 三态与伪代码、基准成绩与图读延迟、指定 SKILL.md 核查 |
| lane4 Microsoft / UIA / SoM | `docs/research/labs-2026-12-25/lane4-microsoft.md` | UIA vs MSAA 实测前台差异、Chromium/Electron a11y 开启条件、OmniParser v3 源码参数与 MIT/AGPL 许可、UFO² 融合算法 |
| lane5 UI‑TARS / Qwen grounding | `docs/research/labs-2026-12-25/lane5-uitars.md` | UI‑TARS‑desktop 包结构与 Operator 抽象、1.0/1.5/Qwen3 坐标约定与 `smart_resize` 精确公式、ScreenSpot‑Pro 榜与 H100 延迟参照、亚秒级分层预算 |
| lane6 开源框架与虚拟鼠标 | `docs/research/labs-2026-12-25/lane6-opensource.md` | 8+ 个开源框架源码级核对、trycua/cua per‑session `overlay.rs` 与 Fitts/涟漪/压扁源码参数、并发锁粒度源码对比 |
| lane7 Windows 本地链路解剖 | `docs/research/labs-2026-12-25/lane7-winlocal.md` | 语音→服务→Rust 完整调用链、click/type/key/drag/scroll 通道矩阵、虚拟光标 8 大断点、契约逐条核实（已落地/部分/未实现）、4 条“我干我的”路线 |
| lane8 macOS 多光标与 Logo token | `docs/research/labs-2026-12-25/lane8-macos-cursor.md` | macOS `CGEvent.postToPid`/`SLEventPostToPid`/`AXPress`/Unicode 键盘投递源码函数、NSPanel 视觉参数、Windows 五光标真实层级、完整 Logo 视觉运动 JSON |

---

## 10. 核心外部来源 URL 总索引（真实非短链，按主题精选；更全清单见各子报告）

**OpenAI 官方**
- Meet Skydive（实时视频流、audio tokens、17×/26×、OSWorld 2.1 11→2 min、叠加绘图、用户输入优先）：https://openai.com/index/meet-skydive/
- Using Skydive on Mac and Windows（own cursor、动鼠标/打字暂停与重接管指针、Action speed 三档、Default/Fastest credits、双击 Esc 1 s）：https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows
- GPT‑6.1 Terra System Card（Skydive 章节：GPT‑6.1 Terra、两级同步低延迟安全探针 §10.4.2）：https://deploymentsafety.openai.com/gpt-6-1-terra/skydive
- Computer use API 主指南（GA `computer` `actions[]`、动作表、`status:"completed"`、`detail:"original"`、BrowserToolset ref/`allowed()`、CodeAct 推荐与 `reasoning:{effort:"low"}`）：https://developers.openai.com/api/docs/guides/tools-computer-use
- Computer use 集成菜谱（1440×900/1600×900、30,000 patch 拒请求、坐标回映射、修饰键 keys 规则、Preview→GA 迁移、Confirm at the point of risk / Pre‑approval）：https://developers.openai.com/api/docs/guides/tools-computer-use-integration
- Images and Vision（32 px patch、`ceil` 公式与 1.2 multiplier、30,000 patch 上限、`high` 2,500 patch 预算）：https://developers.openai.com/api/docs/guides/images-vision
- GPT‑6 Astra（ScreenSpot‑Pro 92.7% vs 76.9%、OSWorld 2.0 72.6%/40min、API Fast mode 2×）：https://openai.com/index/gpt-6-astra/
- CUA 研究博客（像素输入+RL、虚拟鼠标键盘、OSWorld 38.1%/WebArena 58.1%/WebVoyager 87%、文本编辑局限）：https://openai.com/index/computer-using-agent/
- Operator System Card（SL 学感知点击、RL 学纠错适应）：https://openai.com/index/operator-system-card/
- ChatGPT agent 公告（Operator 并入、云端虚拟电脑）：https://openai.com/index/introducing-chatgpt-agent/
- 官方 CUA 示例仓库（持久 runtime 减少往返）：https://github.com/openai/openai-cua-sample-app
- WebSockets agentic loop 加速：https://openai.com/index/speeding-up-agentic-workflows-with-websockets/

**Anthropic / Google / Microsoft 官方**
- Anthropic Computer use tool 文档：https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool ；https://docs.anthropic.com/en/docs/build-with-claude/computer-use
- Anthropic Best practices（分辨率缩放、坐标公式、诊断表、网格/分块无增益实测、文先图后）：https://claude.com/blog/best-practices-for-computer-and-browser-use-with-claude
- Anthropic Developing a computer use model（翻页书式截图漏瞬时动作）：https://www.anthropic.com/engineering/developing-computer-use
- Google Gemini Computer Use 文档：https://ai.google.dev/gemini-api/docs/computer-use
- Google Gemini Computer Use 模型公告：https://blog.google/innovation-and-ai/models-and-research/google-deepmind/gemini-computer-use-model/
- Gemini 2.5 CU Model Card PDF：https://storage.googleapis.com/deepmind-media/Model-Cards/Gemini-2-5-Computer-Use-Model-Card.pdf
- Microsoft UFO：https://github.com/microsoft/UFO ；UFO² 论文：https://arxiv.org/abs/2504.14603
- OmniParser 仓库与源码：https://github.com/microsoft/OmniParser 、https://github.com/microsoft/OmniParser/blob/master/util/omniparser.py 、https://github.com/microsoft/OmniParser/blob/master/util/utils.py
- Windows Agent Arena：https://github.com/microsoft/WindowsAgentArena ；Magentic‑UI：https://github.com/microsoft/magentic-ui
- Chromium `--force-renderer-accessibility` 说明：https://chromium.googlesource.com/chromium/src/tools/+/refs/heads/main/accessibility/inspect
- Electron 无障碍官方文档：https://www.electronjs.org/docs/latest/tutorial/accessibility/

**开源模型与框架**
- UI‑TARS 仓库与解析器：https://github.com/bytedance/UI-TARS 、https://github.com/bytedance/UI-TARS/blob/main/codes/ui_tars/action_parser.py 、https://github.com/bytedance/UI-TARS/blob/main/README_coordinates.md
- UI‑TARS‑desktop 与 SDK：https://github.com/bytedance/UI-TARS-desktop 、https://github.com/bytedance/UI-TARS-desktop/blob/main/docs/sdk.md 、https://github.com/bytedance/UI-TARS-desktop/blob/main/packages/ui-tars/action-parser/src/actionParser.ts
- Qwen2.5‑VL `smart_resize` 源码：https://raw.githubusercontent.com/QwenLM/Qwen2.5-VL/main/qwen-vl-utils/src/qwen_vl_utils/vision_process.py
- Qwen 视觉模型坐标说明（阿里云官方文档）：https://help.aliyun.com/zh/model-studio/vision
- ScreenSpot‑Pro 论文与榜单：https://arxiv.org/html/2504.07981 ；OS‑Atlas：https://osatlas.github.io/ ；SeeClick：https://arxiv.org/abs/2401.10935 ；CogAgent：https://arxiv.org/abs/2312.08914
- trycua/cua 与 Windows per‑session overlay 源码：https://github.com/trycua/cua 、https://github.com/trycua/cua/blob/main/libs/cua-driver/rust/crates/platform-windows/src/overlay.rs
- Skyvern（DOM 光标）：https://github.com/skyvern-ai/skyvern ；browser‑use：https://github.com/browser-use/browser-use
- Bytebot（容器桌面隔离）：https://github.com/bytebot-ai/bytebot ；E2B computer‑use：https://github.com/e2b-dev/computer-use
- Self‑Operating Computer（pyautogui 物理轨迹源码）：https://github.com/OthersideAI/self-operating-computer/blob/main/operate/utils/operating_system.py
- Win:Computer Use（PostMessage + tkinter 假光标）：https://github.com/jnx03/windowncomputeruse/blob/main/win_computer_use/mouse.py 、https://github.com/jnx03/windowncomputeruse/blob/main/win_computer_use/overlay.py
- PowerToys Mouse Without Borders（对端 SendInput 源码）：https://github.com/microsoft/PowerToys/blob/main/src/modules/MouseWithoutBorders/App/Class/InputSimulation.cs
- Interception 过滤驱动：https://github.com/oblitum/interception

**第三方逆向与解读（已在正文标明证据等级，非官方披露）**
- echovic 对 ChatGPT.app / Codex Computer Use（`@oai/sky`）静态与动态边界分析：https://www.echovic.com/blog/ai/chatgpt-computer-use-plugin-security-analysis/
- Valen‑Team `open-skydive`（Skydive macOS 客户端符号观察文档）：https://github.com/Valen-Team/open-skydive/blob/main/docs/observations.md ；仓库：https://github.com/Valen-Team/open-skydive
- Zharf AI 对 Skydive 发布视频末帧与第三方协议分析的综述：https://zharf.ai/en/blog/openai-skydive-chatgpt-computer-use-gpt-6-1-terra

---

## 11. 诚实边界与未决事项汇总

1. **官方未公开的 Skydive 内部指标**：确切实时视频分辨率、动态帧率、码率、网络 RTT 分布、OSWorld 2.1 具体通过率、ScreenSpot‑Pro 在 Terra/Skydive 下的分数均未公开（已知 17×/26×、>10× 宣传、11→2 min 与“准确率相近”）。
2. **逆向结论的证据等级**：`element_index` 树 lineage、`screenshotId` 守卫、CGEvent postToPid 来自 echovic 对 **2026‑07 版 Codex computer‑use / `@oai/sky`** 的分析（作者自行区分了直接验证与推断，且未在 Windows 端到端跑通全部路径）；`displayGeneration`/`steeringRevision`/`HeldInputRelease` 等来自 Valen‑Team 对 Skydive macOS 客户端的**静态字符串/符号提取**，不能等同于服务端行为源码。
3. **本次本地未实测的运行时状态**：因严格只读约束，伙伴光标在真实屏幕上的最终显示效果（高 DPI 清晰度、`UpdateLayeredWindow` 合成帧颜色、`SetWindowDisplayAffinity` 是否设置对截图的实际影响）、UIA Pattern 加 `focus::restore` 后能否完全拉回前台、`GetGUIThreadInfo` 焦点 HWND 对具体 Electron/XAML 编辑器 `WM_CHAR` 的投递成功率，均需后续按仓库队列纪律做受控真机验证。
4. **Gemini 延迟与 SKILL.md**：Gemini CU 单次任务延迟 220/280/290/325 秒为官方散点图人工读图近似值；Gemini `disabled_safety_policies` 官方明确不保证豁免确认。指定只读核查的 `https://raw.githubusercontent.com/google-gemini/demolab/main/skills/gemini-frontend-design/SKILL.md`：**HTTP 200 可访问、15,982 字节、frontmatter v1.0.0，Git 历史仅 1 个提交（2026‑11‑10，`dbb8bb4`），无后续更新**；本次未安装该 Skill。
5. **开源项目个别未逐行核实点**（lane6 已如实降级标注）：OpenAdapt 回放执行器源码、OpenInterpreter 旧 Python Computer 工具源码、browser‑use 最新 1.x 的 CDP overlay 路径未逐行读到源码，相关结论以文档/二手资料为准，报告中已分别标注。
