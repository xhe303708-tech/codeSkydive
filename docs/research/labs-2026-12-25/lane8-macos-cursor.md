# Lane 8 只读解剖：macOS 多光标 / 多通道实现，Windows 现状对照与新 Logo 虚拟光标视觉·运动 token

> 只读范围：`codeSkydive-main`。未修改仓库内任何文件、未运行代码/测试、未驱动本机鼠标键盘。本地事实均附 `文件:行号`；外部 Apple 文档 URL 见末尾第 6 节。
> 解剖日期：2026-12-25。

---

## 1. 结论摘要

1. **macOS 端是"视觉层 + 真实后台输入通道"两层结构**，两者解耦：
   - **视觉层**：每个活跃 agent 一个独立的点击-through 悬浮 `NSPanel`，SwiftUI 画一个圆角三角指针 + 名牌胶囊，跟随每个 step 的坐标滑行；**真实物理鼠标从未被移动**（`app/Sources/codeSkydive/CursorCompanion.swift:1-3`，注释原文："Several agents can operate on screen at once, each moving independently … The real pointer never moves."）。
   - **真实通道**：本地 native helper 通过本地 socket 收请求，事件按 `pid` 定向投递到目标进程：鼠标走 `NSEvent.mouseEvent → CGEvent.postToPid(pid)`（公开 API）、Electron/Chromium 走私有 SkyLight `SLEventPostToPid`、控件动作走 `AXUIElementPerformAction(kAXPressAction / kAXShowMenuAction / kAXConfirmAction)`；键盘走 `NSEvent.keyEvent` / `CGEvent(keyboardEventSource:virtualKey:keyDown:)` 再 `postToPid` 或 SkyLight；Unicode 文本优先 AX `AXSelectedText` 插入，回退带 UTF-16 payload 的 CGEvent 按键，Electron 编辑器再回退"临时粘贴板 + Cmd-V"。
   - **并发模型**：socket 全局队列并发处理请求；`InputGate` 读写锁（后台输入共享、抢前台独占）+ `GestureLocks` 按 `pid` 串行整段手势；服务层 `src/lanes.js` 按应用进程分 lane，跨 app 并行、同 app 指针类手势整段交替、前台独占动作排队。
2. **Windows 端与 macOS 同构**：`native-win` Rust helper 12 线程池、按进程手势锁、共享/独占输入门；后台消息通道（`PostMessageW` / MSAA / CDP）可跨 app 并发，唯一的物理 `SendInput` 通道是独占的。`app-win` 的 `Companion/` 四个 C# 文件是纯视觉层（分层窗口 + Win2D 离屏栅格化），由 `/events` step 点驱动。CHANGELOG 第 464 行"Five cursors"是**跨应用后台通道并发 + 视觉光标同步演示**，不是五条物理鼠标流；体感差异主要来自 Win32 后台消息覆盖面比 macOS 弱、XAML/Chromium 多需短暂抢前台（独占门）、视觉层缺少按压反馈与动效细节。
3. **新 Logo 适配 token**（冰蓝/紫蓝玻璃四瓣花 + 中央深海军蓝圆角三角指针）：第 4 节给出可直接落地的 JSON 数值；第 5 节给出 WinUI 3（`AgentCursorWindow / AgentCursorRenderer / CursorCompanion`）实现要点，明确用 `Composition`/`DispatcherQueueTimer` 渲染与离屏位图，禁止 33ms 全屏 `MagnifierSource` 截图。

---

## 2. macOS 解剖

### 2.1 视觉层：CursorCompanion / AgentCursor（纯展示，不碰物理指针）

#### 2.1.1 多光标容器与生命周期

`app/Sources/codeSkydive/CursorCompanion.swift`

- 字典 `cursors: [String: AgentCursor]` 按 `id` 管理光标（`:9`）；空闲超时 `idleTimeout = 3.5s`（`:10`）。
- `follow(id:agent:point:label:)`：已存在则更新，否则 `makeCursor`（`:13-16`）；`dismiss(id:after:)` 只缩短单个光标的隐藏定时器，不打扰其他光标（`:19-21`）。
- `makeCursor` 先向 `CursorTint.assign(agent:taken:)` 申请不冲突颜色（`:37`），再建 `AgentCursor`（`:38-42`）。
- `preview()` 一次性摆 6 个演示光标（Claude Code / DeepSeek / Codex / WorkBuddy / Grok Bot / 第二个 Claude Code 回退色）（`:25-33`）。

#### 2.1.2 单光标窗口：非激活、点击穿透、跨 Space

`AgentCursor`（`CursorCompanion.swift:57-154`）：

- 画布：`glyphSize = 210×64` pt（`:66`），四周透明留白 `pad = 32`（`:68`），整窗 `size = glyph + 2·pad`（`:69`）；指针尖点相对左上偏移 `tipOffset = (pad+9, pad+9)`（`:71`）；退场时长 `disappearDuration = 0.42s`（`:72`）。
- 窗口 `CursorPanel: NSPanel`：`canBecomeKey = false`、`canBecomeMain = false`（`:52-53`）；构造参数 `[.borderless, .nonactivatingPanel]`（`:84`）；`level = .statusBar`（`:85`）；`backgroundColor = .clear`、`isOpaque = false`、`hasShadow = false`（`:86-88`）；`hidesOnDeactivate = false`（`:89`）；**`ignoresMouseEvents = true`**（`:90`，点击穿透）；`collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]`（`:91`，跨 Space、不进窗口循环）；内容用 `NSHostingView` 包 SwiftUI（`:92`）。
- 定位：`follow` 先翻转 Y 坐标（主屏幕左上原点）（`:101-102`）；无目标点时在真实鼠标位置旁错开排布（`:104-106`）；`orderFrontRegardless()`（`:108`）。
- 滑行：`move(to:)` 中若窗口已可见，用 `NSAnimationContext.runAnimationGroup`，`duration = 0.28s`，`timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)`（`:127-130`）；不可见则直接 `setFrame`（`:133`）。
- 退场：先置 `presence = .disappearing`，`0.42s + 0.04s` 后 `orderOut` 并回调移除（`:137-153`）。

#### 2.1.3 字形：指针 + 名牌胶囊

`app/Sources/codeSkydive/AgentCursorGlyph.swift`

- 形状 `AgentPointerShape`：圆角三角、尖在左上、尾部微凹，贝塞尔/二次曲线轮廓（`:7-23`）。
- 配色与描边 `PointerStyle.forScheme(_:)`：深色模式描边 `white 0.62`、阴影 `black 0.45`；浅色模式描边 `white 0.85`、阴影 `black 0.32`（`:31-35`）。
- 双层氛围光晕（仅指针下方，名牌下不画）：
  - 外层椭圆 `42×34`，模糊 14，偏移 `(-4, 8)`，透明度 深色 0.34 / 浅色 0.24（`:59-63`）；
  - 内层椭圆 `26×20`，模糊 8，偏移 `(4, 13)`，透明度 深色 0.68 / 浅色 0.52（`:65-69`）。
- 指针本体：填充（主题色或渐变），描边 `0.75pt`，尺寸 `22×23`，接触阴影 `radius 2.5, y 1.5`，主题色发光 `radius 8, y 4`（`:71-76`）；绕底部锚点 `(0.50, 0.86)` 摆动（`:50, :77`）；偏移 `(6, 6)`（`:78`）。
- 名牌：11pt Semibold 白字，横向 padding 8、纵向 3.5，胶囊描边 `white 0.28, 0.6pt`，阴影 `black 0.28, r3, y1.5`，最大宽 168，尾部截断，偏移 `(24, 24)`（`:80-93`）。

#### 2.1.4 进场/退场状态与呼吸动效

`AgentCursorView`（`CursorCompanion.swift:177-240`）：

- `TimelineView(.animation(minimumInterval: 1/60, paused: reduceMotion || hidden))`（`:185`）；`reduceMotion` 时停摆。
- 指针摆动 `pointerTilt = sin(t·2.8)·3.8 + sin(t·5.9+1.1)·1.2`（度）（`:188`）；发光脉冲 `glowPulse = 0.90 + 0.14·sin(t·2.6)`（`:189`）。
- 三态 `presence`：`hidden / visible / disappearing`。
  - 透明度：1 / 0（`:203-205`）；
  - 模糊：9 / 0 / 12（`:207-213`）；
  - 缩放：0.72 / 1.0 / 0.86（`:215-222`）；
  - Y 偏移：4 / 0 / -3（`:224-231`）；
  - 进场弹簧 `response 0.34, damping 0.78`；退场 `easeInOut 0.42s`；隐藏态 `linear 0.01s`（`:233-239`）。

#### 2.1.5 颜色与冲突回退

`app/Sources/codeSkydive/CursorTint.swift`

- 主题色：Claude 珊瑚红 `(0.88,0.42,0.28)`、DeepSeek 蓝 `(0.30,0.42,0.98)`、GPT/Codex 紫 `(0.56,0.32,0.86)`、WorkBuddy 绿 `(0.13,0.64,0.36)`、Grok 彩虹渐变五色（`:24-30`）。
- 回退色序：teal / pink / amber / sky / bronze / slate（`:33-40`）。
- `assign(agent:taken:)`：主题色空闲用主题色，否则按 `fallbacks + 主题色` 顺序取第一个未占用色，全被占用再退回主题色（`:55-60`）；无主题色时按 agent 字符串哈希取回退色（`:63-67`）。

### 2.2 真实输入通道：事件怎么定向到目标进程，且不抢鼠标/不抢前台

#### 2.2.1 鼠标：三级回退（AppKit/SwiftUI/Catalyst → Electron SkyLight → AX 树）

调度入口 `native/Sources/OSDNative/Pointer/PointerDriver.swift:14-72`：

- Electron 目标：可用时先走 `ChromiumClick`（SkyLight 左键），失败再 `AXPointerFallback.performClick`（`:33-47`）。
- 其他目标：主路径 `WindowEventPoster.click`（`nsevent-win`），失败再 AX 树回退（`:49-71`）。
- 拖拽 `drag`：`WindowEventPoster.drag` 插值 `leftMouseDown → leftMouseDragged(带 delta) → leftMouseUp`，不动真实指针（`:74-100`；`docs/native-pointer.md:72`）。

**公开 API 路径（nsevent-win）** `native/Sources/OSDNative/Pointer/WindowEventPoster.swift`：

- 坐标换算 `resolvePoints`：窗口像素 → 窗口内左上原点点 → 全局屏幕点（`:42-54`）。
- Y 补偿 `compensatedNSEventLocation`：`y = 主屏高 - localY`（`:58-61`；原理见 `docs/native-pointer.md:15`）。
- 构造事件 `makeEvent`（`:64-98`）：
  - `NSEvent.mouseEvent(with:location:modifierFlags:timestamp:windowNumber:context:eventNumber:clickCount:pressure:)` 取 `.cgEvent`（`:76-86`）；
  - `cg.setIntegerValueField(.eventTargetUnixProcessID, value: pid)`（字段 40）（`:89`）；
  - `.mouseEventWindowUnderMousePointer`（字段 91）、`.mouseEventWindowUnderMousePointerThatCanHandleThisEvent`（字段 92）写目标 `CGWindowID`（`:90-91`）；
  - 滚轮事件写 delta 字段（`:93-95`）。
- 投递：`mv.postToPid(pid)` / `down.postToPid(pid)` / `up.postToPid(pid)`（`:126, :139, :150, :171, :180, :196, :206`）——即 `CGEvent.postToPid(_:)`，**不经过全局 HID 流，真实指针不动**。
- 点击时序：先 `mouseMoved` 等 8ms（`:122-128`）；按下保持 `holdMs`（默认 22ms）再抬起（`:139-150`）；双击间隔 40ms（`:152-153`）。拖拽 14 步、步间隔 12ms（`:157-208`）。

**SkyLight 私有路径（Electron/Chromium 默认）** `native/Sources/OSDNative/Pointer/SkyLight.swift`：

- `dlopen("/System/Library/PrivateFrameworks/SkyLight.framework/SkyLight")` + `dlsym` 解析符号（`:44, :48-57`）：`SLEventPostToPid`、`SLEventSetAuthenticationMessage`、`CGEventSetWindowLocation`、`SLPSPostEventRecordTo`、`CGSMainConnectionID`、`SLSGetWindowOwner`、`SLSGetConnectionPSN`（`:50-56`）。
- `SkyLight.post(_:to:keyboard:)`：符号缺失回退 `event.postToPid(pid)`；键盘事件挂鉴权消息（`:67-71`）。
- 鉴权 `attachAuthentication`：`SLSEventAuthenticationMessage` 类 + `messageWithEventRecord:pid:version:` 工厂（macOS 15+ WindowServer 要求），`SLEventSetAuthenticationMessage` 挂到事件（`:81-91`）；事件内 `SLSEventRecord*` 偏移在 24/32/16 中探测（`:95-101`）。
- 不激活前台的焦点记录：`postActivation` 构造 `0xF8` 字节记录（应用激活/停用），`makeKey` 再发 0x01/0x02 两条 make-key 记录对，只投给目标进程（`:106-133`）；`SLPSPostEventRecordTo` + PSN 解析（`:135-149`）。
- 路由选择 `InputRoute.useSkyLight(for:)`：默认 Electron 走 SkyLight，`"public"` 强制公开路径，`"skylight"` 强制私有路径（`SkyLight.swift:13-19`；`docs/native-pointer.md:78-87`）。

**Chromium 点击序列** `native/Sources/OSDNative/Pointer/ChromiumClick.swift:31-59`：激活记录 → 等 50ms → `mouseMoved` 落点 → (-1,-1) 引物 down/up 开 Chromium user-activation 门 → 目标 down/up 对；事件源 `CGEventSource(stateID: .hidSystemState)`（`:37`）；字段 40=pid、51/91/92=windowID、58=click group、窗口本地点 `CGEventSetWindowLocation`（`:41-55`）。

**AX 树回退** `native/Sources/OSDNative/Pointer/AXPointerFallback.swift`：

- 命中测试：`AXUIElementCopyElementAtPosition`（可见窗口）（`:22`）+ 限界 AX 树几何遍历（最多 300 节点 / 16 层 / 0.65s 超时）（`:10-12, :131-167`）。
- 动作：左键 `kAXPressAction`、右键 `kAXShowMenuAction`，回退 `kAXConfirmAction`，`AXUIElementPerformAction`（`:40, :49, :57`）；沿父链上溯最多 6 层找可用动作（`:42-61`）。
- 滚轮：`AXScrollUpByPage/LeftByPage/RightByPage/DownByPage` 动作或滚动条 `AXValue` 调整（`:65-129`）。

**滚轮 SkyLight 回退** `native/Sources/OSDNative/Pointer/SkyLightScroll.swift:15-40`：激活记录 → `mouseMoved` 盖章 → `CGEvent(scrollWheelEvent2Source:...)` 逐 tick 经 `SLEventPostToPid` 投递（公开路径在 macOS 上会被 WindowServer 丢弃，见 `docs/native-pointer.md:20`）。

#### 2.2.2 键盘：定向投递，不激活目标 app

`native/Sources/OSDNative/KeyInput.swift`：

- `press(pid:spec:)`：解析修饰键（cmd/ctrl/alt/shift/fn）与按键名，先查 `AXIsProcessTrusted()`（`:11-39`）。
- `postKey(pid:keyCode:flags:unicode:chars:...)`：有目标窗口走 `postKeyToWindow`，否则 `withTargetWindow` 解析主窗口（`:41-53`）。
- 事件构造（`postKeyToWindow`，`:62-106`）：
  - 优先 `NSEvent.keyEvent(with:.keyDown/.keyUp, location:.zero, modifierFlags:, timestamp:, windowNumber:, context:nil, characters:, charactersIgnoringModifiers:, isARepeat:false, keyCode:)` 取 `.cgEvent`（`:72-85`）；
  - 失败回退 `CGEvent(keyboardEventSource:virtualKey:keyDown:)`（`:86-87`）；
  - Unicode payload：`down.keyboardSetUnicodeString(stringLength:unicodeString:)` 同时挂到 down/up（`:95-99`）；
  - 投递：`SkyLight.post(down/up, to: pid, keyboard: true)` 或 `down/up.postToPid(pid)`（`:102-105`）。
- 焦点不抢：`withKeyWindow` 临时把目标窗设为 `kAXMainAttribute`（`AXUIElementSetAttributeValue`），函数返回后恢复原主窗，全程不激活 app、不抢屏幕焦点（`:111-129`）。
- 窗口绑定的键盘事件一批按键只解析一次主窗口，避免逐字符 CGWindowList / AX IPC 拖垮后台 app（`:55-60`）。
- 键位映射：`kVK_*` 命名键表（`:178-198`）+ ASCII 键位表（`:200-236`）；字符→`(keycode, needsShift)` 由 `KeysymAlias` / `ShortcutSpec` 补充（`:154-158, :162-176`）。

#### 2.2.3 中文 / Unicode 文本：AX 优先，Unicode 事件回退，Electron 粘贴板兜底

`native/Sources/OSDNative/TextInput.swift`：

- 入口 `type(pid:text:)`：AX 信任检查 → 列表/文件名特判 → Electron 判断（`:12-23`）。
- 多行编辑器优先 `AXSelectedText` 原子插入（`AXUIElementSetAttributeValue(el, kAXSelectedTextAttribute, text)`），250ms 内回读校验（`:32-60, :174-204`）；回读不符才转按键事件，避免重复输入（`:174-185`）。
- 逐段 `sendRun`：AX 插入失败才 `postUnicodeEvents`（`:135-145`）。
- `postUnicodeEvents`：ASCII 字符带虚拟键位；非 ASCII（含中文、emoji）`keyCode: 0` + UTF-16 数组经 `postKey` 的 `unicode:` 通道投递（`:258-268`）；`\n`/`\t` 拆成 Return / Tab 键事件（`:66-73, :236-254`）。
- 单行 TextField 后台提交走 `AXConfirm` 动作（`:150-160`）。
- Electron 编辑器回读失败抛 `needsFocus`，交 `ElectronFocus` 短暂借前台（`:36-41, :84-90`）。

**Electron 短暂借前台 + 粘贴板** `native/Sources/OSDNative/ElectronFocus.swift`：

- `typeWithBriefFocus`：先试 `ElectronBackground`（后台读回校验），失败才 `withBriefFocus` 激活目标（`:13-19`）。
- 粘贴路径 `pasteWithSavedClipboard`：`ScopedClipboard.withTemporaryText` 存回旧内容 → `KeyInput.postKey(pid, keyCode: kVK_ANSI_V, flags: .maskCommand)`（Cmd-V）→ 等 80ms → 恢复粘贴板（`:83-88`）。
- `withBriefFocus`：记原前台 app/主窗 → `kAXFrontmostAttribute` + `activate([])` + `AXRaise` 目标窗 → 最多等 400ms 确认 key 窗 → 执行完恢复原前台（`:103-139, :141-150`）。回复标 `focusTaken: true, focusMs`（`:52`）。
- 粘贴板作用域 `native/Sources/OSDNativeSupport/ScopedClipboard.swift:10-44`：写 `TransientType` / `ConcealedType` 标记，退出时仅当 `changeCount` 仍是自己才恢复旧内容（`:27-38`）。

#### 2.2.4 焦点 / 覆盖窗口限制（实测边界，来自 `docs/native-pointer.md` 与代码注释）

- 纯 `CGEventPostToPid` + 字段 91/92 不带窗口号/窗口坐标时，AppKit 不路由到目标窗（`docs/native-pointer.md:8-11`）；必须用 `NSEvent.mouseEvent` 带 `windowNumber` + Y 补偿（`:13-16`）。
- Electron（`RenderWidgetHostViewCocoa`）在非活跃态忽略合成后台鼠标事件（`:18`）；`NSTextView`（`acceptsFirstMouse == false`）、PencilKit/Freeform 画布忽略后台 `leftMouseDown`/`Dragged`，右键仍可落（`:19`）；`scrollWheel` 在公开路径被 WindowServer 丢弃（`:20`）。
- AX 位置命中只覆盖可见屏上窗口；被遮挡 / 跨 Space 走 AX 树几何遍历（`:31-35`）。
- 菜单栏标题（`AXMenuBarItem`）永不点击，避免把后台 app 留在菜单追踪循环（`AXPointerFallback.swift:44`；`docs/native-executor.md:75`）。
- 目标窗口被本应用自己的结果卡盖住时，由 HUD 浮层避让（视觉层 `outputFloat.Dodge`），不在投递层硬穿。

#### 2.2.5 并发与锁（helper 侧）

- `native/Sources/OSDNative/SocketServer.swift`：accept 队列串行接连接（`:9`），每条请求行在 `DispatchQueue.global(qos: .userInitiated)` 上异步处理（`:84, :108`），`Task { await handler(obj) }`（`:127-128`）。
- `native/Sources/OSDNative/InputGate.swift`：后台输入共享读锁 `shared`，抢前台（ElectronFocus 借前台）独占写锁 `exclusive`（`:20-30`）；注释：不同 app 共享并行，借前台独占（`:3-6`）。
- `native/Sources/OSDNative/InputGate.swift` `GestureLocks`：按 `pid` 一把 `NSLock`，一个 app 同一时间只跑整段手势，拖拽 down/move/up 不与另一拖拽交错；不同 app 互不等待（`:36-50`，注释 `:33-35`）。
- 服务层 lane：`src/lanes.js:1-9`——跨 app（lane key=进程）并行；同 app 共享指针类计划整段交替；独占请求（前台真实鼠标画 / 抢前台 / 无 app 名）等所有 lane 空闲后独占。`src/agent/together.js:7` `MAX_TOGETHER = 5`；`Promise.all` 并发跑各计划并合并结果（`:54-65`）。

### 2.3 macOS 端"多光标同时干活"的完整链路

1. 决策 agent 发 `act_together`（2–5 个计划，各带 `cursor` 名牌）（`src/agent/together.js:18-34`）。
2. 服务按进程分 lane 并发执行；每步产出目标点，经事件流推给 app 侧 HUD（`src/executor/window.js:1-4` 窗口几何由 `CGWindowListCopyWindowInfo` 经 JXA 取，不激活 app）。
3. app 侧 `Model.StepReceived(id, agent, pt, line)` → `companion.Follow(...)`，悬浮面板滑行到该点（`app-win` 对应链路见 3.1；macOS 侧同一事件模型）。
4. helper 把动作定向投到目标 pid：公开 `postToPid` / SkyLight / AX；后台消息不碰全局 HID；只有前台独占动作（画 canvas、借前台）临时占用真实鼠标。
5. 计划结束 `RunEnded` → 光标 1.8s 后退场（`app-win/.../HudWindow.Wire.cs:22`；macOS 侧 `CursorCompanion.dismiss` 同构）。

---

## 3. Windows 端现状解剖（对照 macOS）

### 3.1 视觉层：app-win Companion（C# / WinUI 3，纯展示）

目录 `app-win/src/codeSkydive.Win/Companion/`：

| 文件 | 职责 | 关键证据 |
|---|---|---|
| `CursorCompanion.cs` | 多光标容器，`Dictionary<string, AgentCursorWindow>`，空闲 3.5s；`Follow(id, agent, pointPx, caption, idleTimeoutSec)`；`Preview()` 6 个演示光标 | `:13, :15, :19-29, :37-48` |
| `AgentCursorWindow.cs` | 单光标分层 Win32 窗口；`DispatcherQueueTimer` 16ms 滑行循环；`UpdateLayeredWindow` 顶层 32bpp DIB；per-monitor DPI | `:13-25, :98-100, :164-181, :183-212` |
| `AgentCursorRenderer.cs` | Win2D `CanvasRenderTarget` 离屏栅格化；双层椭圆光晕、指针几何、胶囊名牌；高斯模糊 `GaussianBlurEffect` | `:27-41, :59-71, :74-81, :97-127, :129-153` |
| `CursorTint.cs` | 与 macOS 同色板 + 同冲突回退顺序（hash 算法一致，`:51-54`） | `:14-35, :57-65` |

- 窗口样式位：`WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE`（`AgentCursorWindow.cs:16-21, :99`）；`ULW_ALPHA` + `AC_SRC_ALPHA`（`:22-24, :205-206`）——等价 macOS 的 `nonactivatingPanel` / `ignoresMouseEvents` / `.statusBar`。
- 滑行：`GlideDurationSec = 0.28s`（`:25`）；缓动 `easeInOutCubic`：`t<0.5 ? 4t³ : 1-(-2t+2)³/2`（`:171-174`）；无目标点时在真实鼠标旁错开（`:108-114`）；DPI 变化时重栅格化（`:117-132`）。
- 事件接线：`Model.StepReceived` → `companion.Follow`；`RunEnded` → `Dismiss(id, 1.8)`（`app-win/src/codeSkydive.Win/CommandBar/HudWindow.Wire.cs:9-22`）。
- 画布参数：`Pad = 48`（macOS 32），`DipWidth = 210+2·Pad`，`TipDipX/Y = 9+Pad`（`AgentCursorRenderer.cs:21-25`）；指针几何点序与 `AgentPointerShape` 一一对应（`:101-108`）；名牌 11pt Segoe UI Variable Small Semibold、最大宽 168（`:134-145`）。

### 3.2 真实通道：native-win Rust helper（后台消息并发，物理通道独占）

目录 `native-win/src/`：

- **线程池**：`win/worker.rs:16` `const THREADS: usize = 12;`，`Pool::start` 每线程自带 COM MTA / UIA 客户端 / D3D11 / OCR（`lanes.rs:37-67`；`docs/windows-executor.md:67`）；健康上报 `concurrent: true`（`win/router.rs:119`）。
- **锁**：`KeyLocks<K>` 按进程一把锁（`lanes.rs:140-154`）；`Gate` 共享读 / 独占写，后台消息共享、抢前台独占（`lanes.rs:92-137`；`docs/windows-executor.md:72-75`）。
- **后台鼠标** `input/post.rs`：`PostMessageW(Some(h), WM_MOUSEMOVE / WM_LBUTTONDOWN/UP / WM_LBUTTONDBLCLK / WM_RBUTTON..., WM_MOUSEWHEEL / WM_MOUSEHWHEEL)` 定向到目标子窗 HWND（`:22-24, :58-111`）；修饰键经 `AttachThreadInput` 共享目标线程键态，`SetKeyboardState` 下压后恢复（`:28-52`）。
- **后台文本** `post.rs:114-134`：每 UTF-16 单元一条 `WM_CHAR`；`\n`/`\t` 转 VK 0x0D / 0x09。
- **后台按键** `post.rs:158-184`：`WM_KEYDOWN/UP`（Alt 转 `WM_SYSKEYDOWN/UP`），扫描码经 `MapVirtualKeyW`。
- **XAML**：后台只收 MSAA 纯左键（`accSelect` / `accDoDefaultAction`），拖拽/滚轮/修饰键/方向键回 `needs-focus`（`input/mod.rs:114-123, :135-136, :158-160, :186-198`）。
- **Chromium/Electron**：有 loopback CDP 走 `Input.insertText` / `dispatchKeyEvent`（纯后台）；否则短暂借前台：`AttachThreadInput` + `SetForegroundWindow` + `SendInput` + 恢复前台/指针（`docs/windows-executor.md:108-110`；`input/brief_focus.rs`、`input/foreground.rs`）。
- **物理通道** `input/mouse.rs`：`SetCursorPos` + `GetCursorPos` 校验，失败回退绝对 `SendInput`（`MOUSEEVENTF_MOVE | VIRTUALDESK | ABSOLUTE`）（`:87-101`）；`physical_click` 先 `position_cursor` 再 down/up 对，hold 默认 22ms（`:126-166`）；`physical_key` 先 `foreground::ensure_for_click` 再 `send::key`（`input/mod.rs:208-226`）。
- **后台键盘/中文** `input/keyboard.rs`：`SendInput` `KEYEVENTF_UNICODE`；非 ASCII 或 ≥12 字符走剪贴板 `CF_UNICODETEXT` → Ctrl+V → 恢复旧剪贴板（`:3-5, :20-24`）。
- **独占动作**：`draw`（真实鼠标画）与前台启动在服务层 `laneOf` 置独占，占宿主机桌面（`docs/windows-executor.md:76-77`；`src/lanes.js:4-6`）。

### 3.3 证据：Windows 目前到底是"多视觉光标演示"还是"多真实通道并发"？

**判定：两者都有，且分层与 macOS 一致——跨 app 的后台消息通道可并发，物理 HID 通道只有一条且独占；视觉光标是各计划 step 点的同步显示。**

证据：

1. **并发是真实的（后台层）**：12 线程池 + `concurrent: true`（`native-win/src/win/worker.rs:16`、`lanes.rs:37-67`、`win/router.rs:119`）；按进程手势锁 + 共享/独占门（`lanes.rs:140-154, :92-137`）；服务层 `src/lanes.js` 跨 app 并行、同 app 指针类交替。
2. **物理鼠标只有一条**：所有 `SendInput` / `SetCursorPos` 路径都作用在全局前台会话（`input/mouse.rs:25, :87-101, :148`），且 `draw` / 借前台走独占门（`docs/windows-executor.md:76-77, :126-131`）。并发计划里任何需要前台的动作都会串行，不可能同时存在多个真实指针。
3. **视觉层不产生输入**：`AgentCursorWindow` 是 `WS_EX_TRANSPARENT | WS_EX_NOACTIVATE` 分层窗，只接收 step 点重定位（`AgentCursorWindow.cs:99, :103-149`）；无截图循环、无命中测试。
4. **CHANGELOG 原文**：`CHANGELOG.md:464`（v0.1.2 - 2026-12-17）："**Several cursors at once on Windows.** Agents now drive different Windows apps at the same time, each with its own named cursor, as on the Mac. Five cursors working in five windows finish in about the time of the slowest one instead of one after another."——"five windows / five cursors"对应跨应用并发；`:479` "Agent cursors sway, glow in their colour and fade in and out." 是视觉动效条目。
5. **端侧演示素材**：`docs/images/demo-excel-five-cursors*.gif`、`docs/images/demo-jianying-five-cursors*.gif`；`docs/reproduce-demos.md:66-103`（Excel 五光标：内容走 Excel 脚本接口，后台不碰指针）、`:105-123`（剪映五光标：AX 名称操作，不用截图坐标）。`src/jianying/rebuild.js:1-11`：最多五光标并行铺素材，同锁内"移动播放头→添加"整段交替。
6. **体感不如 macOS 的原因**（代码与文档对照）：
   - Win32 后台 `PostMessageW` 对自绘/遮挡/Chromium 界面覆盖面弱于 macOS 的 `NSEvent+SkyLight+AX` 组合（`docs/windows-executor.md:108`）；XAML 后台只收 MSAA 纯左键（`input/mod.rs:114-123`）。
   - 中文/长文本、修饰键、Chromium 多需短暂借前台，独占门期间其他光标动作排队（`input/keyboard.rs:20-24`；`docs/windows-executor.md:109-110`）。
   - 视觉层当前缺按压缩放、点击涟漪、指针摆动/发光脉冲之外的反馈；进场/退场仅有滑行与隐藏定时器（`AgentCursorWindow.cs:151-159, :164-181`）。

### 3.4 服务层与演示脚本侧的多光标证据

- `src/guides.js:81-100`：`act_together` 指南——2–`MAX_TOGETHER` 个计划并行，各自名牌；调度规则：跨 app 并行；同 app 仅指针类 / Excel 内容计划整段交替；打字、按键、元素索引点击在该 app 排队；`draw` 前台独占。
- `src/guides.js:121-127`：剪映指南——最多 4 光标经 `act_together` 并行铺素材，macOS only（AX 名称操作）。
- `src/guides.js:150-151`：Excel 内容步骤在 `act_together` 共享同一表，光标分互不相交区域。
- `src/agent/together.js:37-48`：计划项 `cursor` 名截断 24 字符；`Promise.all` 并发并合并各计划结果（`:54-65`）。
- `src/jianying/rebuild.js:19-39`：`split(rest, n)` 分组，`act_together` 一次铺剩余素材；`align`/`verify` 收尾。

---

## 4. 新 Logo 虚拟光标视觉与运动 token（适配：冰蓝 / 紫蓝玻璃四瓣花 + 中央深海军蓝圆角三角指针）

> 色值取自仓库设计源：四瓣玻璃花瓣参考 `design/concepts/d-wide-glass.svg`（hsl 215 / 245 蓝紫系，填充不透明度 0.72）；深海军蓝指针参考 `design/src/bloom.js:31-43`（`#22336A → #060B20` 渐变、`#9FB8FF` 光晕、径向 `#F2F6FF → #D0DDFF → #9DB8FF`）。
> 标注：【现状】= 仓库已落地数值；【建议】= 本次为新 Logo / WinUI 3 适配给出的推荐值，可按视觉评审调整。

### 4.1 令牌 JSON

```json
{
  "canvas": {
    "glyphDip": { "w": 210, "h": 64 },
    "padDip": 32,
    "padDipWindows": 48,
    "tipOffsetDip": { "x": 9, "y": 9 },
    "scaleRange": [1.0, 1.6],
    "note": "【现状】macOS pad 32 / Win pad 48；指针尖点在 glyph 左上 (9,9)，窗口左上再叠 pad（CursorCompanion.swift:66-71；AgentCursorRenderer.cs:21-25）"
  },
  "palette": {
    "navyPointer": {
      "fillGradient": ["#22336A", "#060B20"],
      "solidFallback": "#0E1E45",
      "edge": { "color": "#FFFFFF", "opacityLight": 0.85, "opacityDark": 0.62, "widthPt": 0.75 },
      "halo": "#9FB8FF",
      "haloOpacity": 0.55,
      "glowRadial": [
        { "stop": 0.0, "color": "#F2F6FF", "opacity": 0.92 },
        { "stop": 0.45, "color": "#D0DDFF", "opacity": 0.70 },
        { "stop": 0.75, "color": "#9DB8FF", "opacity": 0.25 },
        { "stop": 1.0, "color": "#AAC2FF", "opacity": 0.0 }
      ],
      "contactShadow": { "color": "#000000", "opacityLight": 0.32, "opacityDark": 0.45, "radius": 2.5, "offsetY": 1.5 },
      "accentGlow": { "color": "#6E8CEC", "opacityLight": 0.38, "opacityDark": 0.55, "radius": 8.0, "offsetY": 4.0 }
    },
    "petals": {
      "iceBlue":  { "hsl": "215 88% 78%", "hexApprox": "#96A5F8", "to": "#3F8AF3", "alpha": 0.72 },
      "violet":   { "hsl": "245 88% 78%", "hexApprox": "#9E96F8", "to": "#3F4BF3", "alpha": 0.72 },
      "iceBlue2": { "hsl": "215 88% 78%", "hexApprox": "#96A5F8", "to": "#3F8AF3", "alpha": 0.72 },
      "violet2":  { "hsl": "275 88% 78%", "hexApprox": "#A08FF6", "to": "#5A3FEF", "alpha": 0.72 },
      "blendMode": "normal",
      "glassBlurSigma": 3.2,
      "arrangement": "四瓣透镜花瓣绕中心指针均布，内外边缘沿同一圆环；中心留出指针与径向光晕",
      "note": "【建议】花瓣色相对比 macOS 旧珊瑚红/绿/黄主题色，新光标本体以海军蓝指针为主色，花瓣仅作环绕玻璃装饰；多光标区分靠名牌胶囊与下方回退色，不靠花瓣变色"
    },
    "aura": {
      "outer": { "w": 42, "h": 34, "blurSigma": 14, "offset": [-4, 8], "opacityLight": 0.24, "opacityDark": 0.34 },
      "core":  { "w": 26, "h": 20, "blurSigma": 8,  "offset": [4, 13], "opacityLight": 0.52, "opacityDark": 0.68 }
    },
    "label": {
      "textColor": "#FFFFFF",
      "pillEdgeOpacity": 0.28,
      "pillEdgeWidthPt": 0.6,
      "pillShadow": { "color": "#000000", "opacity": 0.28, "radius": 3.0, "offsetY": 1.5 },
      "fontSizePt": 11,
      "weight": "SemiBold",
      "paddingX": 8,
      "paddingY": 3.5,
      "maxWidthDip": 168,
      "maxChars": 24,
      "truncation": "tail"
    }
  },
  "motion": {
    "glide": {
      "easing": "cubic-bezier(0.25, 0.1, 0.25, 1)",
      "durationSec": { "min": 0.18, "max": 0.42 },
      "formula": "t_sec = clamp(0.12 + 0.0012 * d_px, 0.18, 0.42)",
      "distanceUnit": "主屏幕物理像素；d_px 为本次 step 点与上一帧位置的直线距离",
      "note": "【现状】macOS 固定 0.28s easeInEaseOut（CursorCompanion.swift:127-130）；【建议】按距离映射时长，近距不拖沓、远距不超速，区间封顶 0.42s"
    },
    "entry": { "springResponseSec": 0.34, "springDamping": 0.78, "scaleFrom": 0.72, "blurFrom": 9.0, "offsetYFrom": 4.0 },
    "exit": {
      "durationSec": 0.42,
      "easing": "cubic-bezier(0.42, 0.0, 0.58, 1)",
      "scaleTo": 0.86,
      "blurTo": 12.0,
      "offsetYTo": -3.0,
      "fade": "1 → 0"
    },
    "idleTimeoutSec": 3.5,
    "dismissAfterRunEndSec": 1.8,
    "idleSway": {
      "amplitudeDeg": 3.8,
      "primaryFreq": 2.8,
      "secondaryAmpDeg": 1.2,
      "secondaryFreq": 5.9,
      "phaseSeed": "slot*1.73 + hash(agent)*0.0628"
    },
    "glowPulse": { "base": 0.90, "amplitude": 0.14, "freq": 2.6 },
    "press": {
      "scale": 0.92,
      "scaleDurationSec": 0.12,
      "restoreDurationSec": 0.18,
      "anchor": { "x": 0.50, "y": 0.86 },
      "note": "【建议】仓库现状无按压缩放；按下瞬间指针绕底部锚点缩到 0.92，抬起回弹"
    },
    "ripple": {
      "radiusStartDip": 14,
      "radiusEndDip": 30,
      "durationSec": 0.32,
      "opacityStart": 0.35,
      "opacityEnd": 0.0,
      "easing": "cubic-bezier(0.2, 0.6, 0.2, 1)",
      "color": "#9FB8FF",
      "strokeWidthPt": 1.5,
      "note": "【建议】点击落点扩散圆环；与指针光晕同色系，深色模式 opacityStart 0.42"
    },
    "reduceMotion": {
      "disableSway": true,
      "disableGlowPulse": true,
      "entryScale": 1.0,
      "entryBlur": 0.0,
      "entryOffsetY": 0.0
    }
  },
  "collisionFallback": {
    "rule": "主题色空闲用主题色；被占用按 fallbacks 顺序取第一个未占用；全占用退回主题色",
    "themeTints": [
      { "id": "claude",    "rgb": [0.88, 0.42, 0.28] },
      { "id": "deepseek",  "rgb": [0.30, 0.42, 0.98] },
      { "id": "gpt",       "rgb": [0.56, 0.32, 0.86] },
      { "id": "workbuddy", "rgb": [0.13, 0.64, 0.36] },
      { "id": "rainbow",   "rgb": [0.70, 0.36, 0.84], "gradient": [[0.93,0.27,0.33],[0.95,0.55,0.12],[0.22,0.70,0.36],[0.20,0.52,0.95],[0.62,0.34,0.90]] }
    ],
    "fallbacks": [
      { "id": "teal",   "rgb": [0.06, 0.60, 0.62] },
      { "id": "pink",   "rgb": [0.86, 0.30, 0.56] },
      { "id": "amber",  "rgb": [0.86, 0.58, 0.10] },
      { "id": "sky",    "rgb": [0.07, 0.58, 0.84] },
      { "id": "bronze", "rgb": [0.62, 0.45, 0.30] },
      { "id": "slate",  "rgb": [0.42, 0.48, 0.58] }
    ],
    "note": "【现状】色板与回退顺序见 CursorTint.swift:24-40 / CursorTint.cs:14-35；新 Logo 本体海军蓝不参与主题色竞争，主题色只用于光环/胶囊/光晕"
  },
  "label": {
    "sources": "计划项 cursor 名，截断 24 字符（src/agent/together.js:44）；为空时回退序号 i+1",
    "placement": "指针右侧 (24, 24)，胶囊随指针一起滑行；指针尖点始终落在目标点",
    "visibility": "agent 名为空时不画胶囊（现状 AgentCursorGlyph.swift:80）"
  }
}
```

### 4.2 数值推导备注

- 指针尺寸 22×23pt、光晕椭圆 42×34 / 26×20、模糊 14/8、描边 0.75pt、名牌 11pt / 最大宽 168：均为现状值（`AgentCursorGlyph.swift:59-93`；`AgentCursorRenderer.cs:74-153`）。
- 海军蓝指针渐变 `#22336A → #060B20`、光晕 `#9FB8FF` 0.55、径向四段 `#F2F6FF/#D0DDFF/#9DB8FF/#AAC2FF`：取自 `design/src/bloom.js:32-41`。
- 花瓣 hsl 215/245（建议补 275 紫）、填充 0.72、`blendMode: normal`、soft blur 3.2：取自 `design/concepts/d-wide-glass.svg` 的 `g0/g1` 渐变与 `fill-opacity="0.72"`。
- 按压缩放 0.92、涟漪 14→30 DIP / 0.32s / 0.35→0：仓库现状未实现，属本次建议；落地时与 `press` 事件（click 步）挂钩，不做常驻动画。

---

## 5. WinUI 3 实现要点（适配 `AgentCursorCompanion / AgentCursorWindow / AgentCursorRenderer`）

### 5.1 现状可复用项（已落地，保持）

- 每光标一个分层 Win32 窗口：`WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE`（`AgentCursorWindow.cs:16-21, :99`）；`UpdateLayeredWindow` + 顶层 32bpp DIB（`:183-212`）。
- 离屏栅格化：Win2D `CanvasRenderTarget`（共享 `CanvasDevice.GetSharedDevice()`），`CanvasCommandList` + `GaussianBlurEffect` 画光晕（`AgentCursorRenderer.cs:33-41, :59-71`）；DPI 按 `MonitorDpiAt` 换算，位图随 agent / caption / DPI 变化才重建（`AgentCursorWindow.cs:117-132`）。
- 定时驱动：`DispatcherQueueTimer`（16ms）跑滑行插值，`DispatcherQueue` 线程更新窗口位置（`AgentCursorWindow.cs:164-181`）。
- 颜色冲突回退与 macOS 同算法（`CursorTint.cs:57-65`），保证双端一致。

### 5.2 新 Logo / 动效落地建议

1. **渲染管线**：继续离屏位图 + 分层窗，**不要**改为全屏 `MagnifierSource` 截图轮询（33ms 全屏抓屏会与桌面合成争抢、且无法做到点击穿透）。每个光标一张 DIB：花瓣 + 指针 + 光晕 + 胶囊合成在同一张 premultiplied BGRA 位图；步进帧只调 `SetWindowPos`，不重栅格化。
2. **花瓣层**：在 `DrawAura` 之后、`DrawPointer` 之前画四瓣透镜椭圆（`CanvasGeometry` 椭圆 / 贝塞尔路径），线性渐变按 4.1 `petals` 色值；玻璃模糊用 `GaussianBlurEffect` sigma 3.2，`fill-opacity 0.72`；指针与径向光晕叠在中心最上层。
3. **运动驱动**：
   - 滑行沿用 `DispatcherQueueTimer` 16ms 帧；缓动从现状 easeInOutCubic 换成 `cubic-bezier(0.25,0.1,0.25,1)`，时长按 4.1 `glide.formula` 由物理像素距离映射（16ms 帧内插值即可，无需 Composition 动画亦可；若用 `Compositor.CreateScalarKeyFrameAnimation`，锚定窗口 `Visual` 的 `Offset`，避免逐帧 `SetWindowPos` 抖动）。
   - 进场弹簧 / 退场缩放模糊：映射现状 SwiftUI `response 0.34 / damping 0.78`（`CursorCompanion.swift:235`）；WinUI 可用 `Compositor.CreateSpringScalarAnimation` 或在 timer 里按弹簧方程积分。
   - 按压反馈：click 步触发 `press.scale = 0.92`（0.12s 压下、0.18s 回弹）+ 涟漪 `radius 14→30, 0.32s, opacity 0.35→0`，涟漪画在指针下方第二层位图；`reduceMotion` 时跳过摆动与脉冲。
4. **摆动 / 发光脉冲**：`TimelineView(.animation 60fps)` 在 WinUI 侧对应 timer 每帧更新相位 `t`；`pointerTilt = sin(t·2.8)·3.8 + sin(t·5.9+1.1)·1.2`，`glowPulse = 0.90 + 0.14·sin(t·2.6)`；相位种子 `slot·1.73 + hash·0.0628`（`CursorCompanion.swift:77, :187-189`）。隐藏态暂停 timer，省电并避免残影。
5. **名牌**：胶囊填充用回退色（非海军蓝），文字白色；超长名截断至 24 字符；窗高需容纳胶囊 + 上下 pad，避免光晕被窗口边裁硬边（现状 pad 48 即为此，`AgentCursorRenderer.cs:19-23` 注释）。
6. **多光标并发资源**：5 个光标 = 5 个 HWND + 5 张 DIB；UIA/COM 状态留在 helper 线程池，视觉层不碰 UIA；窗口销毁走 `Dispose` 停 timer、`DestroyWindow`（`AgentCursorWindow.cs:228-234`）。
7. **一致性检查**：双端色板、尺寸、缓动参数以本报告 4.1 为准；macOS 侧 `CursorTint` / `AgentCursorGlyph` 若换 Logo，应与 WinUI 侧同步改色值，避免一端旧珊瑚红一端新海军蓝。

---

## 6. 外部参考（Apple 公开文档）

- `CGEvent.postToPid(_:)`：https://developer.apple.com/documentation/coregraphics/cgevent/posttopid(_:)
- `NSEvent.mouseEvent(with:location:modifierFlags:timestamp:windowNumber:context:eventNumber:clickCount:pressure:)`：https://developer.apple.com/documentation/appkit/nsevent/mouseevent(with:location:modifierflags:timestamp:windownumber:context:eventnumber:clickcount:pressure:)
- `CGEvent(keyboardEventSource:virtualKey:keyDown:)`：https://developer.apple.com/documentation/coregraphics/cgevent/init(keyboardeventsource:virtualkey:keydown:)
- `CGEvent.keyboardSetUnicodeString(stringLength:unicodeString:)`：https://developer.apple.com/documentation/coregraphics/cgevent/keyboardsetsunicodestring(stringlength:unicodestring:)
- `CGEvent.setIntegerValueField(_:value:)`：https://developer.apple.com/documentation/coregraphics/cgevent/setintegervaluefield(_:value:)
- `AXUIElementPerformAction`：https://developer.apple.com/documentation/application-services/axuielementperformaction
- `AXUIElementCopyElementAtPosition`：https://developer.apple.com/documentation/application-services/axuielementcopyelementatposition(_:_:_:_:)

> 仓库内补充参考：`docs/native-pointer.md`（9 app 后台命中实测矩阵与三级回退策略）、`docs/native-executor.md`（op 表与路由 `route` 取值）、`docs/windows-executor.md`（Windows 覆盖请求 / 后台消息 / brief focus 边界）、`docs/reproduce-demos.md`（五光标 Excel / 剪映复现步骤）、`docs/windows-input-spike.md`（后台输入覆盖面实测）。
