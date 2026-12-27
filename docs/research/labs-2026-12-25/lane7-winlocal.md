# lane7-winlocal：Windows 真实点击 / 键盘 / 截图执行链路与虚拟光标断点解剖

> 只读解剖报告（2026-12-25）。仓库根：`codeSkydive-main`。
> 约束遵守：全程仅用 Read / Grep / Glob，未运行任何代码、未跑 live 测试、未杀进程、未驱动本机真实鼠标键盘、未修改仓库内任何文件；本报告是唯一落盘产物。
> 引用以读取时磁盘当前内容为准（今日可能有并行 lane 改动）；行号均为当前文件实际行号。未能在代码中证实的点在第 9 节单独标注。

---

## 1. 核心结论（先看这里）

1. **Windows 的 click 不是单一通道，而是"Node 侧选路 → Rust 助手按表面类型再分层"的两级路由。**
   - Node 引擎层默认把普通 click 的 `route` 定为 `"background"`（`src/engine.js:116`；`src/agent/run-tools.js:239`），仅当带 `modifiers` 或 `option` 时改 `"auto"`。
   - 进入 Rust 助手后，`route` 取值 `"auto"|"physical"|"uia"|"background"`（默认 `"auto"`，`native-win/src/win/router_input.rs:51`），三/四分支：
     - `background` → 按窗口类名分类走 **PostMessage 消息 / MSAA / 临时聚焦 brief-focus**（`router_input.rs:143-156` → `input/mod.rs:107-125`）；
     - `uia` → **UIA Invoke / SelectionItem.Select**，失败且非 strict 回退物理点击（`router_input.rs:157, 182-224, 263-275`）；
     - `auto / physical` → **物理 SendInput + SetCursorPos 移动全局真实光标**（`router_input.rs:158, 163-180` → `input/mouse.rs:126-175`）。
   - 浏览器/Chromium 若已开放 loopback CDP，Node 侧优先走 CDP `Input.dispatchMouseEvent`（`src/executor/native.js:193` → `src/executor/cdp.js:191-223`），CDP 不可达才落到 Rust 助手。
2. **`CursorCompanion.Follow` 的事件源完全来自 Node 服务的 SSE `/events` 流，C# 本地从不自产 step 事件。** 链路：`AgentClient.EventsAsync`（`app-win/.../AgentClient.cs:168-207`）→ `HudModel.Events.cs:17-36` 的 Step 分支 → `StepReceived`（`HudModel.cs:69`）→ `HudWindow.Wire.cs:9-20` 调 `companion.Follow(...)`。语音早期动作（early open/undo）在 Node 侧**不发 step 事件**（`src/agent/early.js:88-100, 113-122`），这是语音场景看不到虚拟光标的首要断点。
3. **后台（background）在 Windows 只实现到"经典 Win32/DirectUI 消息 + XAML MSAA + Chromium 临时聚焦/CDP"这一层；UIA 仅 Invoke/Select 两条 pattern，没有 ValuePattern.SetValue、TogglePattern.Toggle、ExpandCollapse.Expand**（`router_input.rs:263-275`；`input/mod.rs:107-125`）。XAML 的拖拽/滚轮/修饰键组合/Enter/Tab/Escape 多数仍回 `needs-focus`（`input/mod.rs:128-139, 151-162, 164-204`）。
4. **计划文档中"Esc 与物理鼠标大幅移动立即停止 agent"的底线在 Windows 代码里未落地**：Node 与 Rust 两侧都没有低级键盘/鼠标钩子去监听 Esc 或物理指针位移；中止只能来自 `/agent/stop`、steer、语音 barge-in 或模型超时（详见第 6.4 节与第 8.6 节）。
5. 文档 `docs/windows-executor.md:126-134` 写的"Never SetForegroundWindow / SetCursorPos / SendInput"不变量，已被当前 `physical/auto` 路线部分突破：代码确实用了 `SetCursorPos` + 绝对 `SendInput` 移动光标并把目标拉到前台（`mouse.rs:87-101, 148-156`；`foreground.rs:50-88, 147-162`）。文档滞后于实现，应以代码为准。

---

## 2. 调研范围与方法

### 2.1 阅读清单（已逐文件核对）

| 层 | 文件 |
|---|---|
| C# HUD / 语音 | `app-win/src/codeSkydive.Win/CommandBar/HudModel.cs`、`HudModel.Events.cs`、`HudModel.Voice.cs`、`HudModel.Preview.cs`、`HudWindow.cs`、`HudWindow.Wire.cs`、`HudWindow.VoiceKey.cs`、`HudWindow.Preview.cs`、`HudWindow.NativeMaterial.cs`、`HudWin32.cs`、`VoiceInput.cs`、`EarlyVoice.cs`、`VoiceKeyMonitor.cs`、`AgentClient.cs`、`Companion/CursorCompanion.cs`、`Companion/AgentCursorWindow.cs` |
| Node 服务 / 执行器 | `src/engine.js`、`src/step.js`、`src/agent/http.js`、`src/agent/runs.js`、`src/agent/loop.js`、`src/agent/delegate.js`、`src/agent/run-tools.js`、`src/agent/early.js`、`src/executor/native.js`、`src/executor/native/client.js`、`src/executor/native/element-ops.js`、`src/executor/native/frame-ops.js`、`src/executor/cdp.js`、`src/executor/cdp-dom.js`、`src/executor/browsers.js`、`src/executor/approvals.js`、`src/executor/window.js` |
| Rust 助手 | `native-win/src/win/router.rs`、`router_input.rs`、`focus.rs`、`input/mod.rs`、`input/mouse.rs`、`input/post.rs`、`input/msaa.rs`、`input/brief_focus.rs`、`input/foreground.rs`、`input/keyboard.rs`、`input/drag.rs`、`input/surface.rs`、`input/coords.rs`、`input/verify.rs` |
| 文档交叉印证 | `docs/windows-executor.md`、`docs/windows-input-spike.md`、`docs/windows-overhaul-plan.md`、`docs/windows-overhaul-plan-lanes-7-10.md`、`docs/windows-parity/gaps.md`、`docs/windows-parity/audit-2026-12-25.md` |

### 2.2 术语

- **物理路线（physical / auto）**：助手把目标窗口提到前台（focus session），用 `SetCursorPos` 定位后 `SendInput` 发真实鼠标/键盘事件；会动真实光标、可能抢前台。
- **后台路线（background）**：不移动真实光标、不抢前台，优先 PostMessage 定向消息；XAML 走 MSAA；Chromium 走 CDP 或临时聚焦。
- **伙伴窗口（companion）**：C# 侧每个活跃 agent 一个的分层透明虚拟光标 HWND，见第 5 节。

---

## 3. 完整执行链路追踪（语音 → 服务 → 助手 → 输入）

### 3.1 C# 语音采集与提交（桌面端）

1. 低级键盘钩子 `VoiceKeyMonitor`（`app-win/.../VoiceKeyMonitor.cs`）注册 `WH_KEYBOARD_LL`（:75），只认未注入事件（`LLKHF_INJECTED` 过滤，:89），产出 `Tapped / HoldStarted / HoldEnded / HoldAborted` 事件（:52-55）。
2. `HudWindow.VoiceKey.cs` 接线：`Tapped` → 已在听则 `Model.Stop()`，否则 `Model.ToggleListening()`（:17-28）；`HoldStarted` → `Model.StartVoice(continuous:false)`（:31）；`HoldEnded` → `ToggleListening()`（:32）；`HoldAborted` → `Model.Stop()`（:33-37）。
3. `VoiceInput.Start(...)`（`VoiceInput.cs:84-90`）接麦克风与 ASR 引擎，回调 `onPartial / onUtterance / onLevel / onEnd`（:87-90）；`FinishNow()`（:260）在按键抬起时强制收尾。
4. `HudModel.Voice.cs` `Listen()`：`voice.Start(..., onPartial: partial => { Text 校正; Early.Heard(Text); pointMarks.HeardSoFar(Text); Notify(); }, onUtterance: utt => DeliverVoice(heard, pointMarks.Finish()), ...)`（:62-82）。
5. `DeliverVoice`（`HudModel.Voice.cs:107-154`）：先 `Early.Settle(heard)`（:114）；按 `voiceChecksIntent` 走 `client.IntentAsync(...)`（:125 / :138）做指令判定，命中反馈/非指令则不提交，否则 `Submit(verdict.Text ?? heard, point)`（:126 / :151）。
6. `Submit`（`HudModel.cs:100-138`）三分支：Steer → `SteerAsync`（:115）；ContinueLast → `SteerAsync(last)`（:123）；Fresh → `RequestAsync(instruction, thread, context)`（:135）。`RequestAsync`（:223-238）调 `client.RunAsync`。
7. `AgentClient.RunAsync`（`AgentClient.cs:57-73`）`POST /agent`（:66）；`SteerAsync`（:75-86）`POST /agent/steer`；`IntentAsync`（:90-110）`POST /agent/intent`；`EarlyAsync`（:114-124）`POST /agent/early`；`StopAsync`（:126-134）`POST /agent/stop`。

### 3.2 Node 服务 HTTP 与事件总线

- 入口 `src/agent/http.js`：`GET /events` SSE（:46, :120-141，按 `Last-Event-ID` 回放 + 15 s ping）；`POST /agent`（:62）、`/agent/task`（:68）、`/agent/steer`（:77）、`/agent/stop`（:82）、`/agent/early`（:86）、`/agent/intent`（:94）。
- 运行注册 `src/agent/runs.js`：构造时 `this.early = new EarlyActions(rt)`（:53）；`rt.onStep` 统一挂到 `this.publish`（:61）；`publish`（:68-74）写事件日志并广播；`subscribe`（:77）供 SSE 取流。
- 内置 planner 循环 `src/agent/loop.js`：`this.emit` 包一层 `run_id`（:60）；`plan(plan, signal, slot)` 转 `toolbox.plan`（:252），`onStep(step, slot)` 转 `toolbox.onStep`（:253）。
- 委派运行 `src/agent/delegate.js`：`execute(name, args)`（:163-198）；`act` 经 `rt.call("act", plan, CLIENT, { signal, onStep: s => this.onStep(s, cursor) })`（:187-188）；`onStep`（:276-280）→ `resolveStep(...)` → `emit({...ev, agent, agent_id: "channel:<raw>"})`。
- 内置工具箱 `src/agent/run-tools.js`：`clickMarkCall`（:214-245）在点击前手工 `emit({type:"step", app, action:"click", point, ...})`（:236）；`route = CODESKYDIVE_CLICK_ROUTE || "background"`（:239）；`onStep`（:292-296）→ `resolveStep`（:294）→ `emit({...ev, agent, agent_id: "planner:<agent>"})`（:295）。
- 坐标解析 `src/step.js:39-66`：元素中心优先走 `x.elementCentre`（:45-48）；否则取 `x.lastWindow?.(app) ?? x.windows?.get?.(app) ?? x.windowFrame(app)`（:53-54），`toScreen(point, size, frame)`（:57）；输出含 `window_frame`（:64）。
- **早期语音动作** `src/agent/early.js`：`EarlyActions.heard`（:71-86）→ `open(action)`（:88-100）经 `rt.run(..., {reset:false, app, label})` 打开应用；`undo`（:113-122）跑 `quit` 计划。**这两条路径都没有 `onStep` 钩子、不发 step 事件**（:89-100, :117-120）。

### 3.3 Node 执行器到 Rust 助手

- `src/executor/native.js`：
  - `click(app, target, opts)`（:191-215）：先 `viaCdp("click", ...)`（:193），CDP 成功即返回；否则组参数 `button/count/holdMs/modifiers/option/captureId/route/verify`（:199-206），`route` 仅在 `opts.route` 存在时透传（:205）。
  - `type`（:217）、`key`（:219）、`drag`（:220）、`scroll`（:229）**不传 route**；`drag` 仅在 `route` 存在时透传（:220）。
  - 窗口绑定：`this.windows` Map（:36）；`lastSize(app)`（:135）；`element-ops.js` `windowFrame`（:4-11）/`elementCentre`（:15-25）；`frame-ops.js` `capture`（:13-36）/`observeFrame`（:40-70）在 `r.window` 存在时写 `this.windows.set(app, r.window)`（:28, :65）。
  - CDP 优先：`viaCdp`（:151-153）调 `this.cdp.tryOp`；`resolvePort`（`cdp.js:136-156`）探测 `http://127.0.0.1:<port>/json/version`（:150）与 `/json/list`（:163）；默认 Chrome/Edge 未开调试端口时返回 null。
- 助手传输 `src/executor/native/client.js`：JSON lines，`call(op, args, ...)`（:111-114），`send`（:126-134）写 `{"id","op",...args}`。
- Rust 入口 `native-win/src/win/router.rs:95-97`：`click|drag|scroll|type|key` 五个 op 统一 `self.input(op, &app, req)`；`focus_session` 是独立 op（:47, :165）。

### 3.4 Rust 助手内部路由

- 取锁与快照 `router_input.rs:42-47`：每进程手势锁 + 共享 GATE；`input_held`（:49-68）读 `route`（:51），`persistent = route ∈ {auto, physical, uia}`（:54），前后台/焦点/光标快照（:55），非 persistent 且前台被改动时 `focus::restore` 并补 `focusTaken`（:60-63）。
- `click`（:118-160）：元素索引目标（:127-133）或 mark 中心（:136-138）/帧点（:139-141）；`route` 三分支：
  - `"background"`（:144-156）：`click_background` 或 `click_point`，回复强制 `verified:false, effect:"unknown"`，注明"消息已发、视觉效果不可验证"（:152-154）；
  - `"uia"`（:157）→ `uia_click_point`；
  - 其余（:158）→ `physical_click`。
- 表面分类 `input/surface.rs:22-37`：`Chrome_*` / `Intermediate D3D Window` / `CefBrowserWindow` → `Chromium`（:30）；CoreWindow / ApplicationFrameWindow / `Microsoft.UI.Content.*` 等 → `Xaml`（:32）；其余 `Message`。`child_at`（:55-69）深点子窗口；`focus_of`（:93-111）取目标 GUI 线程焦点窗。
- 后台分发 `input/mod.rs:107-125`：
  - `Message` → `post::click`（:111）；
  - `Xaml` → 仅允许左键单击无修饰，`msaa::click`，失败回退顶层窗再失败报 `needs-focus`（:115-122）；
  - `Chromium` → `brief_focus::click`（:124）。
- 物理路线 `input/mouse.rs:126-175`：`position_cursor`（:87-101）先 `SetCursorPos` + `GetCursorPos` 校验（:90-95），未命中再绝对 `SendInput` 虚拟桌面移动（:97-99）；`ModGuard` 兜底释放修饰键（:103-120）；down/up 序列经 `SendInput` `emit`（:25, :156），默认 hold 22 ms（router_input.rs:121），双击间隔 90 ms（mouse.rs:161-165）；Win 键拒绝（:139-141）。

---

## 4. 问题一：Windows 当前 click 到底用什么通道？

### 4.1 路由决策表（按代码现状，非文档描述）

| 阶段 | 条件 | 实际通道 | 代码位置 | 动真实光标？ | 抢前台？ |
|---|---|---|---|---|---|
| Node 选路 | 普通 click，无 `modifiers`/`option` | `route="background"` | `engine.js:116`；`run-tools.js:239` | 否（待助手分层） | 否 |
| Node 选路 | 带 `modifiers` 或 `option` | `route="auto"` | `engine.js:116` | — | — |
| CDP 优先（浏览器） | 浏览器已开放 loopback 调试端口 | CDP `Input.dispatchMouseEvent`（mouseMoved/Pressed/Released） | `native.js:193`；`cdp.js:209-213` | 否（页面内合成事件） | 否 |
| 助手 `background`·Message 表面 | 经典 Win32 / DirectUI / RichEdit | `PostMessageW`：`WM_MOUSEMOVE`+`WM_LBUTTONDOWN/UP/DBLCLK`，坐标 `ScreenToClient` 打包 LPARAM | `mod.rs:110-112`；`post.rs:58-79`（:65-76） | 否 | 否 |
| 助手 `background`·Xaml 表面 | UWP/WinUI 3 控件 | MSAA `accHitTest` → `accSelect(TAKESELECTION)`（列表/树/行/标签）或 `accDoDefaultAction` | `mod.rs:114-122`；`msaa.rs:68-93`（:76, :81） | 否 | 否 |
| 助手 `background`·Chromium 表面 | Electron/Chromium 无 CDP 端口 | `brief_focus`：临时聚焦 → `send::click`（真实 SendInput）→ 还原光标与前台 | `mod.rs:124`；`brief_focus.rs:123-125, 75-121` | 是（聚焦窗口内） | 是（临时，事后还原） |
| 助手 `uia` | 元素/点命中支持 Invoke 或 Select | `IUIAutomationInvokePattern.Invoke`；否则 `SelectionItemPattern.Select` | `router_input.rs:157, 199-224, 263-275`（:265-268, :269-272） | 否（pattern 调用） | 计划称会带前台，实测见 4.3 |
| 助手 `auto/physical` | 其余一切（含 auto 回退） | focus session 提前台 + `SetCursorPos` + `SendInput` down/up | `router_input.rs:158, 163-180`；`mouse.rs:126-175` | 是 | 是（会话内保持） |
| 助手元素索引目标 | `target` 为数字索引 | 非 `uia` 走 `input::click_element`（元素几何中心→后台分层）；`uia` 走 `uia_click_element` | `router_input.rs:127-133`；`mod.rs:82-85` | 视表面 | 视表面 |

### 4.2 键盘 / 文本 / 拖拽 / 滚轮的对应通道（现状）

| op | Message | Xaml | Chromium | 代码位置 |
|---|---|---|---|---|
| `type` | `WM_CHAR`（按 UTF-16 单元） | 同左；`\n`/`\t` 报 `needs-focus` | brief-focus `send::text`；CDP `Input.insertText` | `mod.rs:164-176`；`post.rs:114-134`；`cdp.js:235` |
| `key` | `WM_KEYDOWN/UP`（或 `WM_SYSKEYDOWN/UP`），修饰键经 AttachThreadInput + `SetKeyboardState` 模拟 | 无修饰字符 → `WM_CHAR`；其余 `needs-focus`；Esc/Return/Tab/方向键/组合键均不落地 | brief-focus `send::key`；CDP `Input.dispatchKeyEvent` | `mod.rs:178-204`；`post.rs:158-184`；`cdp.js:254-255` |
| `drag` | `PostMessage` 12 段 `WM_MOUSEMOVE`+`WM_LBUTTONDOWN/UP` | `needs-focus` | brief-focus `send::drag` | `mod.rs:128-139`；`post.rs:81-94`；`brief_focus.rs:127-129` |
| `scroll` | `WM_MOUSEWHEEL/HWHEEL`，每格一条 | `needs-focus` | brief-focus `send::scroll` | `mod.rs:151-162`；`post.rs:97-111`；`brief_focus.rs:131-133` |

### 4.3 与文档/实测的偏差提示

- `docs/windows-input-spike.md:28-30` 明确：UIA pattern 调用（Invoke/Toggle/Expand）实测**会把目标带到前台**；当前 Rust `uia_invoke`（`router_input.rs:263-275`）未做任何焦点/光标还原，与后台不变量存在张力。
- `docs/windows-executor.md:108` 称"Never UIA pattern calls: they bring the target to the foreground"，但代码 `route:"uia"` 分支仍保留 Invoke/Select（`router_input.rs:157, 263-275`）；属"部分实现 + 文档未同步"。
- 高风险应用（终端、密码管理器、 consent/远程 UI）在 Node 侧 `approvals.js:16-25` 与助手 `brief_focus.rs:25-38` 双拒绝；浏览器不在高风险清单（`approvals.js:18` 注释 issue #65），但仍受 `browsers.js:37-55` 用户开关约束。

---

## 5. 问题二：CursorCompanion.Follow 由谁调用、事件源、为何语音时看不到虚拟鼠标

### 5.1 调用链（自下而上）

1. `HudWindow.cs:55` 构造 `companion = new CursorCompanion(dispatcher)`；`:92 WireModelEvents()`。
2. `HudWindow.Wire.cs:9-20`：`Model.StepReceived += (id, agent, pt, line) => { companion.Follow(id, agent, pt, line, idleTimeoutSec: Model.IsBusy ? 10.0 : 3.5); ... }`。
3. `HudModel.cs:69` 声明 `event Action<string,string,ScreenPoint?,string>? StepReceived`；`HudModel.Events.cs:34` 在 Step 分支**无条件** `StepReceived?.Invoke(key, name, step.Point, line)`（不区分本 run / foreign）。
4. `AgentClient.EventsAsync`（`AgentClient.cs:168-207`）`GET /events`（:177），解析 `id:`/`data:` 行（:195-199）；`DecodeEvent`（:209-232）→ `"step"` → `DecodeStep`（:267-274）→ `ParsePoint`（:276-290）。
5. `ParsePoint` 取点优先级：`point:[x,y]`（:278-279）→ `x/y`（:280-281）→ `target` 对象内嵌点（:282-283）→ `window_frame` 中心（:284-288）；全部缺失返回 `null`（:289）。
6. `CursorCompanion.Follow`（`CursorCompanion.cs:19-29`）：按 `id` 查字典，缺则新建 `AgentCursorWindow`（:21-27），再 `cursor.Follow(agent, pointPx, caption, idleTimeoutSec)`（:28）。
7. `AgentCursorWindow.Follow`（`AgentCursorWindow.cs:107-155`）：
   - 点存在 → 用该点；`pointPx` 为 null 且窗口未显示 → 取物理光标偏移 `(+36+slot*24, +36+slot*28)`（:113-119）；已显示则沿用上次目标 + 尖点偏移（:120）。
   - 按目标点所在显示器取 DPI（`MonitorDpiAt`，:122；`HudWin32.cs:198-204`），重算位图缩放（:123-125）。
   - 首次显示 `ShowWindow(SW_SHOWNOACTIVATE)`（:142）+ `SetWindowPos(HWND_TOPMOST, SWP_NOACTIVATE|SWP_SHOWWINDOW)`（:143-144）；已显示则 16 ms 插值 glide（:146-152, 193-210）。
   - `DismissAfter(idleTimeoutSec)`（:153, :157-165）；`hasTarget` 才 `PulseClick()`（:154, :167-188）。

### 5.2 事件数据源结论

- **虚拟光标位置事件完全由 Node 服务经 SSE `/events` 的 `type:"step"` 报文驱动**；C# 侧只做渲染与 glide，不计算目标业务点。`mark` 报文走 `PointMarks.Circle`（`HudModel.Events.cs:16`），不经过 companion。
- step 报文由两条路径产生：内置 planner 的 engine 回调（`engine.js:105 on(...)` → `run-tools.js:292-296`）与委派运行（`delegate.js:276-280`）。`agent_id` 前缀分别为 `planner:<agent>` / `channel:<raw>`。

### 5.3 语音控制时看不到虚拟鼠标的断点清单（按可能性排序）

| # | 断点 | 证据 | 后果 |
|---|---|---|---|
| 1 | **早期语音 open/undo 不发 step 事件** | `early.js:88-100`（open 仅 `rt.run` + label，无 onStep）、`:113-122`（undo 同理）；`runs.js:53` 注册 EarlyActions | 用户说"打开相册"这类早期动作，HUD 收不到任何 step，伙伴光标根本不被创建/移动 |
| 2 | **step 无点且无 window_frame → `point=null`** | `step.js:53-57, 62-64`；`AgentClient.cs:276-289`；`AgentCursorWindow.cs:113-119` | 未观察到帧/窗口绑定缺失时，光标落到物理光标附近偏移位，甚至被判定为"无目标"不脉冲；`type/key/scroll` 步骤本身不带点（`engine.js:121,123,127`），只能靠回退 frame 中心 |
| 3 | **空闲超时过早销毁** | `Wire.cs:11` 非忙时 3.5 s；`AgentCursorWindow.cs:153,157-165` 超时即 `Dispose + onDismiss` 移除；`gaps.md:165`（S2：光标在 3.5 s 后隐藏，截图来不及）、`:181`（R9-1：5 s 后屏上无光标） | 动作间隔 >3.5 s（观察/等待/模型思考）时光标先消失，下一个 step 才重建 |
| 4 | **窗口几何未绑定导致点落在屏外** | `step.js:53-54` 取 `lastWindow/windows/windowFrame`；`native/element-ops.js:4-11`；`frame-ops.js:28,65` | 若助手未回 `window`，帧像素点未换算到全局屏坐标，光标可能出现在其他显示器/负坐标处 |
| 5 | **伙伴窗口未被排除截图 + 分层位图未刷新** | `AgentCursorWindow.cs` 未调 `SetWindowDisplayAffinity`；对比 `HudWindow.NativeMaterial.cs:11` / `HudWin32.cs:84,194` 主窗有 `WDA_EXCLUDEFROMCAPTURE` | 截图/录屏里可能看不到光标；实际屏上是否可见需真机核验（第 9 节标注） |
| 6 | **隐藏命令栏时未联动隐藏/保留伙伴** | `HudWindow.cs:159-166 HideForRun` 只隐藏主窗、还原前台，未触碰 companion；`Wire.cs:21` `RunStarted` 在未听语音时 `HideForRun` | 运行中伙伴与主窗可见性不一致；语音监听态（`!IsListening` 条件）路径不同 |
| 7 | **预览光标与实时链路分离** | `CursorCompanion.Preview()`（:37-48）由 `HudWindow.Preview.cs:10 PreviewCompanions()` 触发，属设置/演示态 | 误把预览光标当实时光标；实时 run 不走该入口 |
| 8 | **foreign 事件过滤只影响文案，不阻止 Follow** | `HudModel.Events.cs:22-33` 仅记 `foreignRuns`，:34 仍 Invoke | 非本 run 的 step 也会驱动伙伴；多 agent 时可能出现非预期光标（非"看不到"，属反向问题） |

---

## 6. 问题三：Windows 后台模式实现程度与支持动作

### 6.1 已实现（后台、不动真实光标）

| 能力 | 表面 | 实现 | 位置 |
|---|---|---|---|
| 左键/右键/中键单击、双击 | Message（Win32/DirectUI） | `WM_MOUSEMOVE`+`LBUTTON/RBUTTON/MBUTTON DOWN/UP/DBLCLK`，`with_mods` 挂修饰键 | `post.rs:58-79`；`mod.rs:110-112` |
| 单击选择/默认动作 | Xaml | MSAA `accHitTest` → `accSelect`（选择项）/ `accDoDefaultAction` | `msaa.rs:68-93`；`mod.rs:114-122` |
| 文本输入 | Message / Xaml | `WM_CHAR` 逐 UTF-16 单元；`\n`/`\t` 转键 | `post.rs:114-134`；`mod.rs:164-176` |
| 字符键（无修饰） | Xaml | 退化为 `WM_CHAR` | `mod.rs:186-197` |
| 滚轮 | Message | `WM_MOUSEWHEEL/HWHEEL`，每 notch 一条，8 ms 间隔 | `post.rs:97-111`；`mod.rs:156-157` |
| 浏览器 DOM 输入 | Chromium（开 CDP 端口） | `Runtime.evaluate` 取矩形 → `Input.dispatchMouseEvent` / `insertText` / `dispatchKeyEvent` | `cdp-dom.js:36-38,43-46,52-53,73,86-92`；`cdp.js:209-255` |
| 元素定位（只读） | 全部 | UIA 树 `ax`、`element` 中心、`hit_test`、`frame`/OCR | `router.rs:74,79,84,89`；`element-ops.js:15-25` |

### 6.2 部分实现 / 降级实现

| 能力 | 现状 | 位置 |
|---|---|---|
| 修饰键组合点击/拖拽 | Message 经 AttachThreadInput + `SetKeyboardState` 挂键态，事后还原；Xaml/Chromium 不走后台 | `post.rs:28-52`；`mod.rs:115-117` |
| 拖拽 | Message 12 段插值；Xaml/Chromium 报 `needs-focus` 或走 brief-focus | `post.rs:81-94`；`mod.rs:134-136` |
| 浏览器无端口 | brief-focus 临时聚焦 + 真实 SendInput，事后还原光标/前台；高风险拒绝 | `brief_focus.rs:75-121`；`mod.rs:124,136,159,167,185` |
| UIA 动作 | 仅 Invoke、SelectionItem.Select；无 Value.SetValue / Toggle.Toggle / ExpandCollapse.Expand / Scroll.Scroll 后台化 | `router_input.rs:263-275`；`spike.md:51,65` 记录其余 pattern 会带前台 |
| 物理路线验证 | 点击前后 luma 签名 60/150/240 ms 采样，`changed_ratio>0.01` 判 `changed` | `verify.rs:18-34`；`router_input.rs:167-174` |

### 6.3 未实现 / 明确拒绝

- Xaml 后台：拖拽（`mod.rs:135`）、滚轮（:158）、Esc/Return/Tab/方向键/修饰组合键（:186-197）、`\n`/`\t` 文本（:169-170）。
- Win 键：助手 `mod.rs:180-181`、`mouse.rs:139-141`、`drag.rs:149-150` 一律 `needs-focus`。
- 后台 Value 写入、后台 Toggle/Expand、后台 ScrollPattern；UIA `ElementFromPoint` 命中后无 pattern 可用即回退物理或报错。
- 第二会话 / 虚拟桌面隔离：代码中无任何会话分离实现（见第 7.4、8.4 节）。

### 6.4 中止 / 接管现状（对照计划底线）

- 计划 `docs/windows-overhaul-plan.md:31`："Esc 与物理鼠标大幅移动立即停止 agent"。
- 代码核实：Node `src/` 全量检索 `Escape/GetAsyncKeyState/raw input/WM_INPUT/LLKHF` 未发现低级钩子；中止信号仅来自 `/agent/stop`（`http.js:82`）、steer（`delegate.js:102,106,114`）、语音 barge-in（`audio.js:103-104` `onCancel`）、模型/等待超时（`abort.js:7,20-29`）。
- Rust 助手侧无 Esc/物理指针监听；`VoiceKeyMonitor`（`VoiceKeyMonitor.cs:75,89`）只监听语音触发键，不做 run 中止。
- 结论：**该底线在 Windows 未实现**；Esc 中止只在命令栏持有焦点、XAML 键路由到 `HandleEscape`（`HudWindow.cs:221` → `Model.Stop()`）时生效，不属于全局低级钩子。

---

## 7. 计划契约逐条核实（已实现 / 部分 / 未实现）

> 对照 `docs/windows-overhaul-plan.md`（5.1/5.3）、`docs/windows-overhaul-plan-lanes-7-10.md`、`docs/windows-executor.md`、`docs/windows-input-spike.md`。

| # | 契约条目 | 状态 | 代码证据 / 偏差 |
|---|---|---|---|
| 1 | 5.1 `focus_session_op(req) -> Value`，OnceLock 会话 `{active,hwnd,prev_foreground,app}`，begin/touch/end 语义 | **已实现** | `foreground.rs:29-32` OnceLock；`:119-125` begin；`:128-133` touch；`:136-142` end_session；`:147-162` ensure_for_click；`:165-235` focus_session_op（begin:184-207 / touch:208-224 / end:225-232） |
| 2 | 5.1 物理 `physical_click`：SetCursorPos + GetCursorPos 校验，失败 SendInput 绝对移动；hold/双击间隔；`via:"send-input"` | **已实现** | `mouse.rs:87-101`；`:126-175`；hold 22 ms（`router_input.rs:121`）；90 ms 双击（`mouse.rs:161-165`）；回复 `via:"send-input"`（:169） |
| 3 | 5.1 键盘：Unicode `KEYEVENTF_UNICODE`；CJK/≥12 字符走剪贴板粘贴并还原旧剪贴板；修饰键 Drop 兜底 | **已实现** | `keyboard.rs:21-24` prefers_clipboard；`:91-101` 剪贴板；`:105-133` physical_type；`send.rs` 修饰键释放（`mod.rs:229-231 reset`） |
| 4 | 5.3 click `route:"background"` → post/msaa，回复 `verified:false, effect:"unknown"` + 备注 | **已实现** | `router_input.rs:144-156`（:152-154）；`mod.rs:107-125` |
| 5 | 5.3 click `route:"uia"` → Invoke/Select，不支持回退物理（strict 除外） | **部分实现** | `router_input.rs:157,182-197,199-224,263-275`；仅 Invoke/Select，无 Value/Toggle/Expand；pattern 调用未还原前台 |
| 6 | 5.3 click `route:"auto"` → physical 前台会话，不调 brief-focus 事后还原 | **已实现** | `router_input.rs:158,163-180`；`foreground.rs:147-162`；`physical_click` 内不调 brief_focus |
| 7 | 5.3 verify:true 物理点击：前后 luma 签名，60/150/240 ms，`changed_ratio>0.01`，不因此判失败 | **已实现** | `verify.rs:18-34`；`router_input.rs:167-174`；`engine.js` 不把 `unchanged` 当错误（`router_input.rs:172-174` 仅注记） |
| 8 | 5.3 type `method:"auto|clipboard|unicode"`，后台不走 WM_CHAR | **部分实现** | `keyboard.rs:105-124`；物理路由剪贴板/Unicode 已分；后台 `type_text` 仍走 `post::text`（`mod.rs:172`），与"物理路线不走 WM_CHAR"一致，但后台路线未区分 method |
| 9 | 5.3 `focus_session` op 接入路由 | **已实现** | `router.rs:47`；`router_input.rs` 调 `foreground::focus_session_op`；`native.js:260` 透传 `focus_session` |
| 10 | CDP 机会主义浏览器通道（不重启浏览器、失败不阻断物理回退） | **部分实现** | `cdp.js:136-156` 探测端口；`cdp-dom.js:86-92` tryCdpAction 超时返 null；`native.js:193` CDP 优先、失败落助手；但默认浏览器未开端口即不可用，且 `cdp-dom.js` 只覆盖 click_ref/click_point/type_text/key |
| 11 | 浏览器开关服务端拦截（`browsers.js`） | **已实现** | `browsers.js:37-49` enabledBrowsers；`:52-55` browserAllowed；高风险清单 `approvals.js:16-25` |
| 12 | Esc / 物理鼠标大幅移动全局中止 | **未实现** | 见 6.4；无低级钩子（Node/Rust 双侧检索为空） |
| 13 | 伙伴光标：点击涟漪脉冲、平滑 glide、空闲销毁、跨 DPI | **已实现（渲染层）** | `AgentCursorWindow.cs:154,167-188` PulseClick；`:193-210` glide；`:157-165` DismissAfter；`:122-125` 按显示器 DPI |
| 14 | 伙伴窗口 Topmost / ClickThrough / NOACTIVATE / 分层 | **已实现** | `AgentCursorWindow.cs:18-22` 样式常量；`:102-104` CreateWindowEx（`WS_EX_LAYERED|TRANSPARENT|TOPMOST|TOOLWINDOW|NOACTIVATE`，父窗 0）；`:142-144` SHOWNOACTIVATE + TOPMOST |
| 15 | 伙伴 HWND 排除截图 | **未实现（遗漏）** | 主窗 `HudWin32.cs:84,194` + `HudWindow.NativeMaterial.cs:11` 有 `ExcludeWindowFromCapture`；`AgentCursorWindow.cs` 未调用（对照 lanes-7-10.md:18 契约） |
| 16 | UIA 可靠性：失败不永久缓存、线程级实例 + 懒重试 | **部分实现** | `gaps.md:233`（R13-5）：循环内 UIA 启用/可见/前台预检未接；`gaps.md:234`（R13-6）：`uia.find`/`element {index}` 只按最后 ax 缓存，交错 explorer 覆盖；`bbox_content` 未减窗口原点致 SoM bbox 压扁 |
| 17 | Xaml 标题栏拖拽/resize 物理验证 | **未通过（已知缺陷）** | `gaps.md:235`（R13-7）：titleDrags 14 / changed 0，resizes 9 / changed 0，物理 SendInput 无实测变化；`drag.rs:137-206` |
| 18 | 文档不变量"Never SendInput/SetCursorPos/SetForegroundWindow" | **已被实现突破（文档滞后）** | 物理路线 `mouse.rs:90,98,148,156`；`foreground.rs:50-88`；`brief_focus.rs:58-59`；`docs/windows-executor.md:126-134` 需更新 |

---

## 8. 四条"我干我的他干他的"路线：优缺点与最小改动落地方案

> 原则：以下仅为方案设计，不改代码；所有改动点精确到文件:行号 + 函数名。现状基线见第 4、6 节。

### 8.1 路线 A：UIA Invoke / Value / Select / Toggle / Expand 后台化

**现状**：`router_input.rs:263-275` `uia_invoke` 只做 Invoke（:265-268）与 SelectionItem.Select（:269-272）。

**优点**：
- 不发鼠标消息、不动光标；对控件语义最稳，可直接命中菜单/列表/开关/标签。
- 元素由 `ax`/`element`/`hit_test` 只读定位，无需坐标换算。

**缺点**：
- Spike 实测 Invoke/Toggle/Expand/Scroll 会把目标带到前台（`spike.md:28-30,51,65`）；ValuePattern.SetValue 替换整段文本且同样带前台。
- 覆盖取决于目标应用 UIA 提供的 pattern；DirectUI/自定义画布常无 pattern。
- 跨进程 COM 线程亲和性与 0x80004005 风险（`gaps.md:234`）。

**最小改动落地方案**：
1. `native-win/src/win/router_input.rs:263` `uia_invoke`：在 Invoke、Select 之后追加 `TogglePattern.Toggle`、`ExpandCollapsePattern.Expand/Collapse`、`ValuePattern.SetValue`（文本写入时先读 `Value` 再替换）；每种 pattern 失败单独记录 `via`，不互相吞错。
2. 同文件 `uia_click_point`（:199-224）/`uia_click_element`（:182-197）：pattern 调用前后补 `focus::snapshot()`（`focus.rs:19-29`）与 best-effort `focus::restore`（`focus.rs:51-81`），对齐后台不变量；strict 模式下 pattern 不可用直接报错而非回退物理。
3. `src/executor/native.js` click（:191-215）：`uia` 路线回复解析新增 `via:"uia-toggle"|"uia-expand"|"uia-value"` 字段（`action-result.js` 归一化）。
4. 文本后台化优先走 `ValuePattern.SetValue`（Xaml/Chromium 编辑框），Message 表面保留 `WM_CHAR`；`input/mod.rs:164-176 type_text` 按 `kind(f)` 分支前先尝试 UIA 文本 pattern。
5. 风险闸：elevated 目标仍走 `permission: elevated`（`brief_focus.rs:34-38` 同款清单），UIA 不跨 UIPI 强写。

### 8.2 路线 B：PostMessage / SendMessage 定向消息（不激活窗口）

**现状**：`post.rs` 已覆盖 click/drag/wheel/text/key；`mod.rs:107-125,128-139,151-162,164-204` 按表面分发。

**优点**：
- 纯后台、零光标移动、零前台抢夺；经典 Win32/DirectUI 最可靠。
- 实现成本最低，复用现有 `child_at`（`surface.rs:55-69`）与 `focus_of`（:93-111）。

**缺点**：
- Xaml/Chromium 单 HWND 渲染， posted mouse/key-down 多被忽略（`spike.md:31,46-58,66,80-82`）；富文本/画布读真实光标，拖拽消息不落地（`mod.rs:135`）。
- 消息可达性依赖控件类名；覆盖窗口下控件需 `ChildWindowFromPointEx` 深点（`surface.rs:55-69` 已有）。
- 无可靠回读，效果只能 luma/hash 旁证（`verify.rs`）。

**最小改动落地方案**：
1. `input/post.rs:58 click`：保留 `WM_MOUSEMOVE` 前置；对 DirectUI/Explorer 列表项补 `WM_LBUTTONDBLCLK` 之外的 `LVM_*` 消息（可选），避免默认动作双击打开文件（对照 `msaa.rs:16` SELECT_ROLES 已在 MSAA 侧规避）。
2. `input/mod.rs:114-122` Xaml 分支：消息路线仅在 `kind==Message` 用 post；Xaml 文本/字符键继续 `WM_CHAR`，组合键不再尝试 post（现状已拒绝，保持）。
3. `src/step.js:53-57`：后台消息路线优先用助手回传的 `window` 几何换算点，避免帧像素直接当屏坐标（补 `window_frame` 缺失时的 `windowFrame` 懒调用，`native/element-ops.js:4-11`）。
4. 不改 `brief_focus` 作为后台退路；消息路线回复固定 `effect:"unknown"`（`router_input.rs:152-154` 现状）。

### 8.3 路线 C：Chrome / Edge CDP `Input.dispatchMouseEvent`（页面内合成事件）

**现状**：`cdp.js:191-255`（鼠标/滚轮/文本/键）；`cdp-dom.js:86-92`（DOM 矩形解析）；`native.js:193` 优先；端口探测 `cdp.js:136-156`。

**优点**：
- 纯后台、不抢前台、不动真实光标；事件在页面内可信，坐标走 CSS 像素 + DPR 换算（`cdp.js:158-187` session）。
- 对 Electron/Chromium 覆盖最好；`insertText` 对 CJK/Emoji 友好。

**缺点**：
- 仅当目标进程已带 `--remote-debugging-port`（或可复用 loopback）；默认 Chrome/Edge 不带端口，`resolvePort` 返 null（`cdp.js:136-156`）。
- 不覆盖非 Chromium 内核；跨页面 iframe 需 `Target.attachToTarget`；安全策略/扩展可拦。
- 不能驱动浏览器外壳（地址栏、标签页拖放）。

**最小改动落地方案**：
1. `src/executor/cdp.js:136 resolvePort`：除固定端口扫描外，读 `DevToolsActivePort` 文件（用户数据目录下）与进程命令行 `--remote-debugging-port`；失败保持 null，不重启浏览器（契约 `overhaul-plan.md:197-198`）。
2. `cdp-dom.js:43-46`：`Runtime.evaluate` 矩形解析扩展 iframe 遍历；`:36-38` 鼠标事件补 `buttons` 状态与 `deltaX/Y` 滚轮对齐 `cdp.js:230`。
3. `native.js:193` 路线标注：CDP 成功回复 `route:"cdp"`，进入事件总线时在 step 报文带 `via:"cdp"`，供伙伴光标区分动画（见 8.5）。
4. 浏览器开关仍前置 `browsers.js:52-55`；高风险清单 `approvals.js:16-25` 不变。
5. 可选：对受管 Electron 应用，在启动参数写入调试端口（`native/client.js` 启动助手/应用处），但不改动用户个人浏览器配置。

### 8.4 路线 D：虚拟桌面 / 第二会话隔离

**现状**：仓库内**无实现**；助手约束为"用户交互桌面会话、medium 完整性"（`docs/windows-executor.md:38-42`）。

**优点**：
- 真隔离：agent 在另一会话/桌面操作，物理光标、前台、焦点完全不干扰用户；可并行多个受控会话。
- 不依赖控件表面类型，隔离桌面内仍可用物理 SendInput 或消息。

**缺点**：
- Windows 服务会话 0 看不到交互桌面；需要新建桌面（`CreateDesktop`）或第二登录会话，权限/完整性/音频/剪贴板隔离复杂。
- UWP/WinUI 在非交互桌面渲染受限；截图需跨桌面 `Windows.Graphics.Capture` 跨会话支持有限。
- 工程量最大；当前无 UIA/消息/CDP 跨桌面复用层。

**最小改动落地方案（分阶段）**：
1. 助手侧新增 `native-win/src/win/desktop.rs`：`CreateDesktopW` + 枚举窗口/`OpenInputDesktop`；`router.rs` 增加 `desktop` 上下文（类似 `focus_session`，`foreground.rs:165-235` 模式）。
2. `input/mouse.rs:87-101`、`post.rs`、`brief_focus.rs` 所有 Win32 调用句柄在隔离桌面内解析；`focus.rs:19-29` 快照限定该桌面。
3. 截图链路 `capture_pool.rs` 绑定隔离桌面 HWND；Node 侧 `src/platform/win32.js` 增加桌面名参数透传。
4. 第一阶段仅支持"同会话第二桌面"（`CreateDesktop` + 切换），不做第二登录会话；UAC/elevated 目标仍拒绝跨完整性。
5. 配置开关默认关闭；`docs/windows-executor.md` 补隔离桌面约束与已知限制（UWP 渲染、跨桌面 WGC）。

### 8.5 后台不动物理鼠标的优先路由阶梯（建议落地顺序）

```
click(app, target, opts)
 ├─ 0. 高风险/浏览器开关拦截 ............ guard.js / approvals.js:16-25 / browsers.js:52-55
 ├─ 1. CDP（Chromium 且端口可达）...... native.js:193 → cdp.js:191-223（纯后台）
 ├─ 2. UIA pattern（Invoke/Select/Toggle/Expand/Value）. router_input.rs:157,263-275（带前台还原）
 ├─ 3. 表面消息（Message→PostMessage；Xaml→MSAA）... mod.rs:107-125（纯后台）
 ├─ 4. 临时聚焦 brief-focus（仅非高风险 Chromium/Electron）. brief_focus.rs:75-121（事后还原）
 └─ 5. 物理 SendInput（auto/physical；最后兜底）..... mouse.rs:126-175
```
对应改动点：
- `src/engine.js:116` / `run-tools.js:239`：默认 `background` 保持；新增 `CODESKYDIVE_CLICK_ROUTE` 之外按表面类型自动降级的阶梯开关。
- `router_input.rs:143-159`：`background` 分支内部先尝试 CDP 不可达后的 UIA，再 post/msaa；避免一上来 brief-focus。
- `native.js:191-215`：把 `route` 选择结果回写 step 报文 `route` 字段，供 HUD 与审计。

### 8.6 Esc / 物理鼠标优先接管（补齐计划底线，当前未实现）

**现状缺口**：无全局低级钩子；中止只走 HTTP `/agent/stop`（`http.js:82`）。

**最小改动落地方案**：
1. C# 侧新增低级钩子（仿 `VoiceKeyMonitor.cs:40-75,84-101` 的 `SetWindowsHookEx(WH_KEYBOARD_LL)`）：监听 `VK_ESCAPE`，未注入事件（`LLKHF_INJECTED` 过滤，:89）触发 `Model.Stop()`；挂载点 `HudWindow.cs:90-91`（与 `voiceKey` 并列）。
2. 物理指针接管：新增 `WH_MOUSE_LL` 钩子，记录钩子安装前 `GetCursorPos`；一旦检测到真实指针位移超过阈值（如 200 px）或左键按下，先 `Model.Stop()` 再放行事件；事件在 agent 运行期间不吞掉，只做中止信号。
3. Node 侧 `src/agent/resident.js:120-121` 已有 `stop()` 中止 `AbortController`；钩子事件经既有 SSE/客户端通道触发 `StopAsync`（`AgentClient.cs:126-134`），不新增服务端口。
4. Rust 助手侧在每个 `physical_click`/`physical_type`/`physical_drag` 前后检查中止标志（复用 `reset` 通道 `mod.rs:229-231`），中止后 `modifiers_up()` 兜底释放。
5. 阈值/开关进 `AppPrefs`；高风险会话中钩子只中止不注入。

### 8.7 C# 伙伴窗口：Topmost / ClickThrough / NOACTIVATE / 跨 DPI 补强

**现状**（`AgentCursorWindow.cs`）：
- 样式 `WS_EX_LAYERED|TRANSPARENT|TOPMOST|TOOLWINDOW|NOACTIVATE`（:18-22, :103）；父窗 0（:104）；`SHOWNOACTIVATE`（:142）；DPI 按目标点 `MonitorDpiAt`（:122）；glide 用 `SWP_NOSIZE|SWP_NOACTIVATE`（:205-206）。

**待补强改动点**：
1. **排除截图**：构造后调 `HudWin32.ExcludeFromCapture(hwnd)`（`HudWin32.cs:194`；封装 `HudWindow.NativeMaterial.cs:11`），对齐主窗；位置：`AgentCursorWindow.cs:102-105` CreateWindowEx 之后。
2. **跨 DPI 拖动**：`Follow`（:122）已按目标显示器取 DPI；补充 glide 期间目标跨显示器时重算 `currentDpi` 并 `RenderBitmap(dpi)`（:131-137 现有 agent/caption/dpi 变化重渲染分支），避免位图缩放滞后。
3. **ClickThrough 校验**：`WS_EX_TRANSPARENT`（:19）已透传命中；保留，不接收鼠标消息；WndProc 维持 `DefWindowProc`（:29, :63）。
4. **NOACTIVATE**：显示/移动均带 `SWP_NOACTIVATE`（:144, :206）；勿在 `ShowWindow` 用 `SW_SHOW`（现状 `SW_SHOWNOACTIVATE` :142 正确）。
5. **多光标槽位避让**：`CursorCompanion.cs:23` slot 序号 + tint 分配；`AgentCursorWindow.cs:116-118` 偏移随 slot 递增，跨 DPI 偏移量按 `scale` 换算（现状 `:117-118` 未乘 scale，建议修正）。
6. **空闲与可见性**：`Wire.cs:11` 非忙 3.5 s 偏短，建议观察/等待态延长；`HudWindow.HideForRun`（:159-166）补伙伴可见性策略（运行中保留、结束按 `RunEnded` Dismiss，`Wire.cs:22`）。

---

## 9. 未完全核实 / 存疑点（需真机或后续 lane 复核）

1. **伙伴光标真机可见性**：`AgentCursorWindow` 未调 `SetWindowDisplayAffinity`，截图是否被排除、分层位图在高 DPI 下是否清晰，未在本机驱动核验（遵守只读约束）；`gaps.md:181` R9-1 记录 5 s 后屏上无光标，可能同时含超时销毁与截图排除两个因素。
2. **UIA pattern 前台漂移实测**：`router_input.rs:263-275` 调用后未做焦点还原；是否真的把目标带到前台、能否被 `focus::restore` 拉回，需真机对照 spike 矩阵复测。
3. **CDP 默认端口探测**：`cdp.js:136-156` 仅扫 loopback 端口与 `/json/version`；未核实是否读取 `DevToolsActivePort` 或进程命令行（代码内未见）。
4. **early 动作是否经 engine 回调补发 step**：`early.js:88-100,113-122` 未见 `onStep`；但 `rt.run` 内部 `engine.plan` 是否另行发 step 未逐行展开 `run-tools.js`/`loop.js` 全部分支，结论以当前读取为准。
5. **`src/executor/window.js` 为 macOS JXA 实现**（:5, :35-42）：Windows 几何兜底走 `native/element-ops.js:4-11` 与 `frame-ops.js:28,65`；若两条都缺，`step.js:53-54` 兜底链落空，伙伴点可能为 null。
6. **R13-5/R13-6/R13-7** 细节以 `gaps.md:233-235` 与 `audit-2026-12-25.md` 为准；本报告未复测对应 bench，仅复述代码定位。
7. 未读文件：`HudModel.Watch.cs`、`HudModel.Permission.cs`、`AgentClient.Mark.cs`、`OutputFloat.cs`、`PointMarks.cs`、`ShellApp.cs`、`web-route.js`、`highrisk.js`、`guard.js`；不影响第 4–8 节主链路结论，但事件旁路（mark/卡片避让）未展开。

---

## 10. 关键断点文件:行号索引

### 10.1 语音 → 提交
- `app-win/.../VoiceKeyMonitor.cs:52-55`（事件）、`:75`（钩子）、`:89`（注入过滤）
- `app-win/.../HudWindow.VoiceKey.cs:17-37`（Tapped/Hold 接线）
- `app-win/.../VoiceInput.cs:84-90`（Start 回调）、`:260`（FinishNow）
- `app-win/.../HudModel.Voice.cs:62-82`（Listen）、`:107-154`（DeliverVoice）、`:114`（Early.Settle）、`:126/:151`（Submit）
- `app-win/.../EarlyVoice.cs:28`（Heard）、`:45`（EarlyAsync）、`:56`（Settle）、`:65`（Drop）
- `app-win/.../AgentClient.cs:57-73`（RunAsync）、`:75-86`（Steer）、`:90-110`（Intent）、`:114-124`（Early）、`:126-134`（Stop）

### 10.2 Node 服务 / 执行器
- `src/agent/http.js:46,62,68,77,82,86,94,120-141`（路由与 SSE）
- `src/agent/runs.js:53,61,68-77`（EarlyActions / onStep / publish）
- `src/agent/loop.js:60,252-253`（emit / plan / onStep）
- `src/agent/delegate.js:163-198,276-280`（execute / onStep）
- `src/agent/run-tools.js:214-245,236,239,292-296`（clickMarkCall / route / onStep）
- `src/agent/early.js:71-86,88-100,113-122`（heard / open / undo，无 step）
- `src/step.js:39-66`（resolveStep 几何换算）
- `src/executor/native.js:36,135,151-153,191-215,217,219,220,229`（执行器）
- `src/executor/native/element-ops.js:4-25`；`src/executor/native/frame-ops.js:13-36,40-70`
- `src/executor/cdp.js:136-156,191-223,230,235,254-255`
- `src/executor/cdp-dom.js:36-38,43-46,52-53,73,86-92`
- `src/executor/browsers.js:37-55`；`src/executor/approvals.js:16-25`

### 10.3 Rust 助手
- `native-win/src/win/router.rs:47,95-97`（focus_session / input 分发）
- `native-win/src/win/router_input.rs:42-68`（锁/快照/还原）、`:118-160`（click 路由）、`:163-180`（physical_click）、`:182-197`（uia element）、`:199-224`（uia point）、`:263-275`（uia_invoke）
- `native-win/src/input/mod.rs:82-85,87-105,107-125,128-139,141-162,164-176,178-204,208-226,229-231`
- `native-win/src/input/mouse.rs:87-101,126-175`
- `native-win/src/input/post.rs:28-52,58-79,81-94,97-111,114-134,158-184`
- `native-win/src/input/msaa.rs:68-93`
- `native-win/src/input/brief_focus.rs:25-38,40-73,75-121,123-141`
- `native-win/src/input/foreground.rs:119-142,147-162,165-235`
- `native-win/src/input/focus.rs:19-29,33-46,51-81`
- `native-win/src/input/verify.rs:18-34,37-55`
- `native-win/src/input/coords.rs:6-23`；`surface.rs:22-37,55-69,93-111`
- `native-win/src/input/keyboard.rs:21-24,91-101,105-133`；`drag.rs:137-206`

### 10.4 伙伴光标
- `app-win/.../HudModel.cs:69,97,100-138,223-252`
- `app-win/.../HudModel.Events.cs:7-11,13-36,76,78-95`
- `app-win/.../HudWindow.cs:55,92,159-166,296`
- `app-win/.../HudWindow.Wire.cs:9-22`
- `app-win/.../Companion/CursorCompanion.cs:19-29,31-35,37-48`
- `app-win/.../Companion/AgentCursorWindow.cs:18-22,102-105,107-155,157-165,167-188,193-210`
- `app-win/.../HudWin32.cs:84,194,198-204,206,262`
