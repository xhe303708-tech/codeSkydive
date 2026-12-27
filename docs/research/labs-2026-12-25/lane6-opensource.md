# Lane 6：GitHub 顶级开源 computer-use 与虚拟鼠标框架调研（源码/文档只读核查）

> 调研日期：2026-12-25。方法：通过 `general_search` + `web_fetch` / PowerShell 直连 GitHub raw、blob、API 逐文件核查源码；未修改本地仓库、未跑 live 测试、未驱动本机真实输入。
>
> **证据分级**（报告内每条结论均按此标注）：
> - **【源码实测】**：直接读到了源码文件原文，参数/API/锁结构来自该文件。
> - **【文档/二手】**：仓库 README、官方文档、第三方包说明，未读到对应实现源码。
> - **【建议值】**：本报告给出的工程建议，不是任何开源项目源码里的现成数值。
>
> 所有 URL 均为调研时实际访问过的 GitHub/文档链接；`@<tag>` 表示该文件在指定标签（branch/release tag）下的版本。

---

## 1. 结论先行（精简版）

1. **"看得见虚拟指针移动与点击特效，但不移动用户物理光标"** 在开源世界里有四种互不相同的实现层级，混用是常见误判：
   - **A. 后台消息点击 + 自绘覆盖层**：点击走 `PostMessage`/UIA/MSAA 到目标窗口的消息队列（系统全局光标完全不动），视觉由一个点击穿透的分层置顶窗口（或浏览器 DOM 元素）自绘。代表：trycua/cua（Windows 后台档）、jnx03/windowncomputeruse（默认档）。
   - **B. 合成指针设备 / 内核级注入**：走系统输入队列但不抢前台、不移动物理光标（pen/touch/合成指针设备、过滤驱动 send）。代表：cua 的合成笔/触摸路径、Interception 驱动。
   - **C. 隔离沙箱 / VM 内鼠标**：鼠标动作发生在虚拟机或容器化 X11 桌面内，宿主机光标天然不被触碰。代表：Bytebot（Xvfb + VNC/noVNC + nut-tree）、E2B Desktop Sandbox（microVM + Xfce + 流屏）。
   - **D. 浏览器内 DOM 光标**：高亮/箭头元素注入页面 DOM，只作用于浏览器页面，与操作系统级光标是两个层级。代表：Skyvern `cursorOverlay.js`、browser-use `buildDomTree.js`（0.1.48 标签）。
2. **仍然移动用户物理全局光标** 的开源框架：Self-Operating Computer（pyautogui）、OpenAdapt（桌面回放 PyAutoGUI 路径）、OpenInterpreter OS mode（宿主机真实桌面）、Mouse Without Borders（对端机 SendInput），以及上述 A 类项目的"前台/兜底"路径（SendInput + 切前台）。
3. **并发锁粒度**：开源项目里实测到的最细粒度是 **会话/Agent 级分区（cua 按 SessionId 持有各自 RenderState）+ 单窗口 HWND 级输入 Guard**；没有在源码中发现"应用级键盘焦点锁"或"屏幕区域矩形冲突检测"的现成实现，属建议设计。
4. **视觉插值参数**：cua 与 WinCU 源码里有完整的曲线/特效参数（贝塞尔/弹簧/涟漪/压扁/轨迹/隐藏）；点击前停顿、按下缩放 0.85–0.92、涟漪扩散 ms、空闲自动隐藏 ms 等，源码实测值与建议值在第 5 节列表对照。

---

## 2. 总览表

| 项目（仓库） | 隔离形态 | 可见虚拟指针 | 是否移动物理光标 | 底层输入 API | 并发/锁粒度 | 证据 |
|---|---|---|---|---|---|---|
| trycua/cua | 宿主机；按会话多光标 | 是（分层置顶覆盖层 + 多会话光标） | 后台档不动；前台兜底档会动 | 后台：UIA Invoke / MSAA / PostMessage；合成：CreateSyntheticPointerDevice + InjectSyntheticPointerInput；前台：SendInput + SetForegroundWindow 切换 | 会话级 RenderMap<SessionId, RenderState>；输入按 HWND Guard | 【源码实测】 |
| Skyvern | 浏览器（Playwright/CDP） | 是（页面内 JS 覆盖层：箭头 + 轨迹 + 点击环） | 否（DOM 层，OS 光标不动） | Playwright locators / CDP；覆盖层 `page.evaluate` 注入 | 单会话内顺序；未见跨会话锁 | 【源码实测】 |
| browser-use | 浏览器（Playwright/CDP） | 是（页面内编号高亮框 + 标签；1.x 另有 CDP Overlay.highlightRect） | 否（DOM/CDP 层） | Playwright locators；DOM 高亮 JS（0.1.48 标签） | 单会话内顺序 | 【源码实测】（0.1.48）；主分支 1.x 【文档/二手】 |
| Bytebot | 容器化 Linux 桌面（Xvfb + x11vnc + noVNC） | 是（虚拟 X 桌面内光标，VNC 画面可见） | 否（隔离容器内） | nut-tree / libnut（X11 XTest）+ uiohook-napi；Xvfb DISPLAY :0 | 单沙箱内顺序；跨沙箱由容器隔离 | 【源码实测】 |
| OpenInterpreter OS mode | 宿主机真实桌面（--os Computer API） | 否（未见自绘合成光标） | 是（宿主机指针） | 桌面自动化工具链；文档要求 Accessibility / 录屏权限 | 未见源码级并发设计 | 【文档/二手】 |
| Self-Operating Computer | 宿主机真实桌面 | 否（螺旋轨迹是物理移动真实指针） | 是 | PyAutoGUI（Win32 SendInput / X11 XTest / CGEvent） | 单 Agent 顺序 | 【源码实测】 |
| OpenAdapt | 宿主机；录制-回放框架 | 否 | 桌面回放路径是 | 录制 uiohook/pynput；回放 PyAutoGUI；浏览器适配器 Playwright | 单流程顺序 | 【源码实测（结构）】；回放执行器源码未逐行读到 |
| E2B computer-use（desktop / open-computer-use / anthropic-computer-use） | 隔离 microVM Linux Xfce | 是（VM 内光标，流屏可见） | 否（隔离 VM 内） | E2B SDK 鼠标/键盘动作路由进沙箱；X11 桌面 | 单沙箱内；一个沙箱同时只允许一路流屏 | 【源码实测（README/模板）】 |
| Interception（oblitum/interception） | 宿主机；输入过滤驱动 | 驱动本身不画光标；配合用户态自绘 | 注入档喂系统输入队列；不切前台 | 过滤驱动 + interception_send；按设备句柄区分键鼠 | 按物理设备句柄 | 【源码实测（README/API）】 |
| Mouse Without Borders（PowerToys） | 跨机 KVM；本机不造第二光标 | 对端机上随 SendInput 出现 | 是（对端机全局光标） | 对端 SendInput（MOUSEEVENTF_ABSOLUTE）；本机 LowLevel Hook 捕获 + 加密 TCP | 单指针；修饰键状态机 | 【源码实测】 |
| Win:Computer Use（jnx03/windowncomputeruse） | 宿主机；默认后台档 | 是（tkinter 置顶覆盖层：箭头 + 轨迹 + 名称 chip） | 默认 PostMessage 档不动；兜底 pyautogui 档动 | PostMessageW 到 HWND（WM_MOUSEMOVE/LBUTTONDOWN/UP）；兜底 SendInput | 单 Agent；状态文件 + 覆盖层进程 | 【源码实测】 |
| HID / 第二光标类（MouseMux、EitherMouse、cpnmouse、ViGEm、Arduino HID） | 宿主机 | 多光标需过滤驱动 + 自绘 | 标准多只 HID 鼠合并为一个系统指针 | 过滤驱动 / Raw Input / 虚拟 HID | 按设备 | 【文档/二手】 |

---

## 3. 逐项目详查

### 3.1 trycua/cua —— 多会话后台输入 + 合成覆盖层（源码实测最完整的一档）

仓库：<https://github.com/trycua/cua>；驱动代码位于 `libs/cua-driver`，Rust crate 在 `libs/cua-driver/rust/crates/`。

#### 3.1.1 覆盖层实现（不抢占用户光标）

- **文件**：`libs/cua-driver/rust/crates/platform-windows/src/overlay.rs`
  blob：<https://github.com/trycua/cua/blob/main/libs/cua-driver/rust/crates/platform-windows/src/overlay.rs>
- 【源码实测】覆盖层窗口样式：`WS_EX_TRANSPARENT | WS_EX_LAYERED | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW`，跨整个虚拟屏幕；约 125 Hz（8 ms WM_TIMER）重绘；tiny-skia 栅格化 → BGRA DIB → `UpdateLayeredWindow`；Z 序由 `SetWindowPos` 周期性抬到被钉住的目标窗口之上。窗口不激活、不接收鼠标输入（`WS_EX_TRANSPARENT`），因此它只是"画上去"的指针，不会吃掉用户点击。
- 【源码实测】**并发模型**：覆盖层是一个按会话（`SessionId`）分键的 `RenderMap`，每个已声明会话持有自己的 `RenderState`（独立视觉状态）；跨线程命令经 channel 投递，覆盖层跑在独立线程；会话结束走 hook 移除，含复活墓碑（tombstone）与复活（revival）逻辑。早期版本曾是进程级单例，并发会话互相 last-writer-wins 覆盖，后改为会话级分区。
- 【源码实测】空闲隐藏：空闲后 180 ms 淡出（idle-hide fade）；会话 badge/名称的显隐、按压边缘由光标 hook 观察，发布时不锁覆盖层。

#### 3.1.2 输入分发梯次（后台 vs 前台）

- **文件**：`libs/cua-driver/rust/crates/platform-windows/src/input/delivery.rs`
  blob：<https://github.com/trycua/cua/blob/main/libs/cua-driver/rust/crates/platform-windows/src/input/delivery.rs>
- 【源码实测】后台档按梯次尝试：UIA `Invoke` → MSAA → `PostMessage`（按窗口类有"静默丢弃"矩阵，说明某些类收不到消息时会落空）；前台档：`SendInput` + `SetForegroundWindow` 切换；另有 `NoActivateGuard`（`WS_EX_NOACTIVATE`）与按窗口划分的 Guard。
- **文件**：`libs/cua-driver/rust/crates/platform-windows/src/input/inject.rs`
  blob：<https://github.com/trycua/cua/blob/main/libs/cua-driver/rust/crates/platform-windows/src/input/inject.rs>
- 【源码实测】合成指针路径：`CreateSyntheticPointerDevice` + `InjectSyntheticPointerInput`（pen/touch）；另有被门控的 `NtUserInjectMouseInput`/`TouchInput` 内核注入路径；每个目标窗口独立 Guard。

#### 3.1.3 运动与特效参数（源码实测）

- 缓动函数：`libs/cua-driver/rust/crates/cua-cursor-motion/src/ease.rs`
  <https://github.com/trycua/cua/blob/main/libs/cua-driver/rust/crates/cua-cursor-motion/src/ease.rs>
  【源码实测】含 linear / quad / quadOut / cubic / quint / spring / springDamp / springDamp2 / lerp / lerpAngle。
- 运动参数：`.../cua-cursor-motion/src/params.rs`
  <https://github.com/trycua/cua/blob/main/libs/cua-driver/rust/crates/cua-cursor-motion/src/params.rs>
  【源码实测】spring 0.72、peak_speed 900、min_start 300、min_end 200、turn_radius 80、start/end handle 0.3、arc_size 0.25。
- 特效：`.../cua-cursor-motion/src/effects.rs`
  <https://github.com/trycua/cua/blob/main/libs/cua-driver/rust/crates/cua-cursor-motion/src/effects.rs>
  【源码实测】
  - 轨迹：secs 0.18、fade_len 60、steps 26、tail_width 2、head_width 12、alpha 0.38。
  - 磁吸：MAGNET_SECS 0.7、MAGNET_INFLATE 6；涟漪：RIPPLE_SECS 0.52；点击特效：CLICK_FX_SECS 0.55；压扁：SQUISH 0.12；按压 PRESS 0.09，按压进入 0.05 s，释放弹簧 0.22 s。
  - 涟漪半径 `r = 8 + 44·ease_out`（三次 ease_out），线宽 `4·(1-k)+1`，alpha `0.75·(1-k)`。
  - 辉光：alpha = 速度×0.00014（上限 0.42），半径 `30·(1+…)`。
- 时机与档位：`.../cua-cursor-motion/src/style.rs`
  <https://github.com/trycua/cua/blob/main/libs/cua-driver/rust/crates/cua-cursor-motion/src/style.rs>
  【源码实测】`DEFAULT_FIXED_MS = 1430.0`；Fitts 档 `150 + 120·log2(D/W+1)`，钳制 300–1000 ms；Adaptive Fitts 档 `400 + 120·log2(D/W+1)`，钳制 450–1300 ms。
- 主题文档：`libs/cua-driver/docs/cursor-themes.md`
  <https://github.com/trycua/cua/blob/main/libs/cua-driver/docs/cursor-themes.md>
  【源码/文档实测】悬浮环 4 s 循环、摇摆 3.3 pt、浮沉 3.9 pt、倾角 2.5°；光晕 28 pt 直径、中心 11% 不透明；旋转 heading/lean/off，lean 上限 30°（拖动中 15°）；名称 chip 0.1 s 等待、0.5 s 保持、约 1 s 淡出；footprint 42 pt；小于 40 pt 的跳动跳过。

---

### 3.2 Skyvern —— 浏览器 DOM 内虚拟光标覆盖层

仓库：<https://github.com/Skyvern-AI/skyvern>

- **Python 薄封装**：`skyvern/webeye/cursor_visualization.py`
  <https://github.com/Skyvern-AI/skyvern/blob/main/skyvern/webeye/cursor_visualization.py>
  【源码实测】提供 `cursor_init / cursor_move / cursor_click_ring` 等静态方法，内部经 Playwright `page.evaluate` 调用注入 JS。
- **覆盖层 JS**：`skyvern/webeye/scraper/cursorOverlay.js`
  <https://github.com/Skyvern-AI/skyvern/blob/main/skyvern/webeye/scraper/cursorOverlay.js>
  【源码实测】
  - 光标圆点：20 px 圆，`rgba(255,68,68,0.7)`，白色 2 px 描边，`z-index 2147483647`，`pointer-events: none`。
  - 轨迹：路径上每 8 px 一粒 6 px 圆点，`rgba(255,68,68,0.45)`，0.8 s ease-out 淡出，轨迹点上限 120。
  - 点击环：40 px，3 px 描边 `rgba(255,68,68,0.8)`，缩放 0.5 → 2.5，0.4 s ease-out，600 ms 后移除。
- **本质辨析**：这些元素活在页面 DOM 里，随截图/截图标注呈现；Playwright 实际点击走 locator/CDP，**OS 级全局光标不会被移动**。它与"操作系统层光标"是两个层级：DOM 元素被浏览器合成到页面位图，系统指针由窗口管理器绘制。

---

### 3.3 browser-use —— 浏览器内编号高亮覆盖层

仓库：<https://github.com/browser-use/browser-use>

- **实测标签**：`0.1.48`，`browser_use/dom/buildDomTree.js`
  <https://github.com/browser-use/browser-use/blob/0.1.48/browser_use/dom/buildDomTree.js>
  【源码实测】
  - 高亮容器：`position: fixed`、`pointerEvents: none`、`z-index 2147483640`、透明底。
  - 12 色调色板；元素覆盖层 2 px 实线边框，背景色 + `"1A"`（约 10% 不透明）。
  - 标签：基色底、白字、padding `1px 4px`、圆角 4 px、字号 `min(12, max(8, height/2))`；labelWidth/Height 默认 20/16。
- **主分支现状**：1.x 主分支已移除该经典 DOM JS（main 树内 `browser_use/dom/` 不存在 `buildDomTree.js`）；当前高亮走 `browser_use/repl/highlight.py` 及 CDP `Overlay.highlightRect` 一类通道（【文档/二手】，见 browser-use-pi 文档 <https://docs.browser-use-pi.org/zh/dom-tool/>）。
- 【源码实测】与 Skyvern 同理：覆盖层在浏览器 DOM/CDP 层，不触碰 OS 光标。

---

### 3.4 Bytebot —— 容器化 Xvfb + VNC/noVNC 隔离鼠标

仓库：<https://github.com/bytebot-ai/bytebot>

- **桌面镜像**：`docker/bytebot-desktop.Dockerfile`
  <https://github.com/bytebot-ai/bytebot/blob/main/docker/bytebot-desktop.Dockerfile>
  ；`packages/bytebotd/Dockerfile`
  <https://github.com/bytebot-ai/bytebot/blob/main/packages/bytebotd/Dockerfile>
  【源码实测】Xvfb（`DISPLAY :0`）、x11vnc、noVNC + websockify；输入层 nut-tree（libnut-core）+ uiohook-napi。
- **动作层**：`packages/bytebotd/src/computer-use/computer-use.service.ts`
  <https://github.com/bytebot-ai/bytebot/blob/main/packages/bytebotd/src/computer-use/computer-use.service.ts>
  【源码实测】`mouseMoveEvent / mouseClickEvent / mouseWheelEvent / screendump / getCursorPosition`；点击间隔 150 ms、滚轮 150 ms。
- **nut 服务**：`packages/bytebotd/src/nut/nut.service.ts`
  <https://github.com/bytebot-ai/bytebot/blob/main/packages/bytebotd/src/nut/nut.service.ts>
  【源码实测】nut-tree 封装的动作执行器（X11 XTest 路径）。
- **本质辨析**：鼠标动作发生在容器内的虚拟 X 桌面；VNC/noVNC 把该桌面画面推给客户端，客户端看到的指针是虚拟桌面里的指针；宿主机物理光标与隔离容器之间没有输入通路。

---

### 3.5 OpenInterpreter OS mode —— 宿主机真实桌面（物理指针）

仓库：<https://github.com/OpenInterpreter/open-interpreter>；桌面文档：<https://www.openinterpreter.com/docs/desktop/install>

- 【文档/二手】OS mode（`--os`）提供 Computer API：截图 → 判断点击/输入/热键 → 再截图核验；文档明确"Interpreter controls real desktop apps"，macOS 需授权 Accessibility + 录屏，Windows 首启 UAC。即动作直接作用在宿主机真实桌面，未见自绘合成光标或隔离层。
- 【文档/二手】当前仓库主分支为 Rust/Codex 风格分叉，内含 `codex-rs` 下 computer-use 配置与桌面模块；旧 Python 实现的 Computer 工具未逐行读到源码。
- **分类**：宿主机、物理指针；不是沙箱/VM 隔离鼠标。

---

### 3.6 Self-Operating Computer —— pyautogui 物理指针（含螺旋轨迹）

仓库：<https://github.com/OthersideAI/self-operating-computer>

- **文件**：`operate/utils/operating_system.py`
  <https://github.com/OthersideAI/self-operating-computer/blob/main/operate/utils/operating_system.py>
  【源码实测】
  - `pyautogui.moveTo(x, y, duration=0.2)`；到达后绕目标画螺旋：半径 50、时长 0.5 s，每步 `duration=0.1`；最后 `pyautogui.click(x, y)`。
  - 按键 `pyautogui.keyDown/keyUp`；字符 `pyautogui.write`。
- **本质辨析**：这段"螺旋示踪"是物理移动真实指针的轨迹，不是覆盖层假光标；PyAutoGUI 在 Windows 走 SendInput、Linux 走 X11 XTest、macOS 走 CGEvent（底层库：<https://github.com/asweigart/pyautogui>）。

---

### 3.7 OpenAdapt —— 录制-回放框架（桌面回放为物理指针）

仓库：<https://github.com/OpenAdaptAI/OpenAdapt>

- 【源码实测（结构）】仓库分 `packages/desktop`、`packages/capture`、`packages/flow` 与 `legacy/openadapt/adapters`；浏览器适配器走 Playwright；桌面回放历史上由 PyAutoGUI 执行；录制侧采集鼠标/键盘/屏幕（uiohook/pynput 类）。
- 【证据缺口】未逐行读到回放执行器源码（legacy 包内 adapter 多为视觉分割/分段模型）；其桌面回放路径分类按"物理指针"处理，正式落地前建议复核回放执行器具体调用。

---

### 3.8 E2B computer-use —— 隔离 microVM 桌面

- 仓库（沙箱模板/示例）：<https://github.com/e2b-dev/desktop>
- 应用层：<https://github.com/e2b-dev/open-computer-use>、<https://github.com/e2b-dev/anthropic-computer-use>
- 【源码实测（README/模板）】
  - 每个沙箱彼此隔离；底层 Linux + Xfce，桌面环境可在 `template/` 自定义。
  - SDK 提供 `move_mouse / left_click / drag / scroll / write / press` 等动作，路由进沙箱内执行；显示流推送到客户端，**同时只允许一路流屏**。
  - open-computer-use README：经键盘、鼠标、shell 命令操作计算机，直播沙箱画面。
- **本质辨析**：鼠标在 microVM 内的 X11 桌面里活动；宿主机不持有该指针；隔离边界是虚拟机，不是消息队列。

---

## 4. 补充：Windows 虚拟鼠标 / 多光标开源与半开源项目

### 4.1 Interception（oblitum/interception）—— 过滤驱动级后台输入

仓库：<https://github.com/oblitum/interception>

- 【源码实测（README/API）】基于 WDK 7.1 的键盘/鼠标过滤驱动；软件侧 API 按**设备句柄（context）**区分每一只鼠标/键盘，可拦截、改写、阻断 stroke，也可 `interception_send` 注入；多设备独立处理（Node 绑定：<https://www.npmjs.com/package/node-interception>；AHK 绑定 AutoHotInterception 社区帖）。
- 【机制归类】属 B 类：输入走系统队列、按设备追踪；驱动本身不绘制屏幕光标，第二光标需上层用户态自绘配合。Linux 侧同体系：<https://gitlab.com/interception/linux/tools/>（udevmon/ intercept/ uinput/ mux，基于 libudev + libevdev，虚拟设备走 uinput）。

### 4.2 Mouse Without Borders —— 跨机 KVM，本机不造第二光标

仓库：<https://github.com/microsoft/PowerToys>，模块 `src/modules/MouseWithoutBorders/`

- **对端注入**：`App/Class/InputSimulation.cs`
  <https://github.com/microsoft/PowerToys/blob/main/src/modules/MouseWithoutBorders/App/Class/InputSimulation.cs>
  【源码实测】对端用 `SendInputEx` + `MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE`（坐标 0–65535 归一化）合成鼠标/键盘；修饰键有状态机；`InputHook.RealData` 标记区分本机真实数据与回放数据。
- **本机捕获**：`App/Class/InputHook.cs`
  <https://github.com/microsoft/PowerToys/blob/main/src/modules/MouseWithoutBorders/App/Class/InputHook.cs>
  【源码实测】LowLevel 鼠标/键盘钩子捕获，加密 TCP（默认 15100/15101）发往对端。
- **机制归类**：跨机共享一套指针；在对端机上 SendInput 移动的是该机全局光标，**同一台机器上它并不产生第二个独立光标**。

### 4.3 Win:Computer Use（jnx03/windowncomputeruse）—— 覆盖层假光标 + PostMessage 后台点击

仓库：<https://github.com/jnx03/windowncomputeruse>

- **输入**：`win_computer_use/mouse.py`
  <https://github.com/jnx03/windowncomputeruse/blob/main/win_computer_use/mouse.py>
  【源码实测】
  - 默认：`PostMessageW(hwnd, WM_MOUSEMOVE/WM_LBUTTONDOWN/WM_LBUTTONUP, …)`，先取目标点 HWND，再 `screen_to_client`；真实光标保持不动。
  - 兜底：`_real_click_fallback` 走 pyautogui（即 SendInput 路径）。
  - 虚拟指针动画：弹簧 `ω = 5.5 / duration`（按设定时长整定）；默认 `mouse_move_duration_s = 0.25`；拖拽/滚轮也有分段插值。
- **覆盖层**：`win_computer_use/overlay.py`
  <https://github.com/jnx03/windowncomputeruse/blob/main/win_computer_use/overlay.py>
  【源码实测】
  - tkinter 独立进程、`overrideredirect` + topmost + 透明色，点击穿透；每 50 ms 读 `state.json` 取虚拟指针位置/角度/按压态。
  - 轨迹 deque（`TRAIL_LENGTH`）；两段式隐藏：先 chip 名称淡出并收缩成圆点，再光标短暂绽放到 1.15× 后收缩到 0、窗口 alpha 到 0。
  - 缓动：smootherstep（`6p⁵ − 15p⁴ + 10p³`）；渲染值用临界阻尼一阶滤波逼近目标，`τ_up = 0.35·wake`、`τ_dn = 0.35·fade`，dt = 0.016；空闲阈值 `label_hide_after_s / cursor_hide_after_s` 可配。

### 4.4 同机第二光标：现实边界与相关项目

- 【机制事实】Windows 标准模型只有一个系统指针：插入多只标准 HID 鼠标，输入会合并进同一个指针；要在同屏显示多个独立光标，必须靠过滤驱动/Raw Input 按设备追踪 + **上层自绘光标**。
- 相关项目（【文档/二手】，非开源源码为主）：
  - MouseMux（商业）：按设备独立光标，支持 pen/touch/虚拟手柄（ViGEm）等输出类型，手册 <https://www.mousemux.com/pages/manual/>。
  - EitherMouse（免费软件）：多鼠标各自独立光标。
  - cpnmouse（SourceForge 遗留 XP 驱动）：早期多设备多指针裸驱动。
  - ViGEm：虚拟 HID 手柄/设备总线；Arduino USB HID 复合设备：对 OS 呈现为第二只 HID，但仍合并进单指针，除非配套驱动/软件自绘。
  - deskcrew（Rust crate，文档 <https://docs.rs/deskcrew/latest/deskcrew/>）：按 Agent 自绘品牌色光标，动作走 Windows 辅助功能/窗口消息，合成笔兜底；【文档/二手】，未读到其 GitHub 源码。

---

## 5. 视觉插值参数对照表（源码实测 vs 建议值）

> 说明："源码实测"列是上面逐文件读到的真实数值；"建议值"列是本报告给出的工程参考，不代表任何现成项目。

| 参数 | 源码实测（项目 / 数值 / 出处） | 建议值（【建议值】） |
|---|---|---|
| 移动曲线 | cua：贝塞尔/弹簧（spring 0.72、peak_speed 900）；WinCU：弹簧 ω=5.5/duration；Skyvern：直线轨迹点；Self-Op：pyautogui 线性 + 螺旋 | 短距离（<120 px）弹簧直推；长距离（>300 px）贝塞尔弧线 + Fitts 法定时长 |
| 移动时长分档 | cua：Fitts 150+120·log2(D/W+1) 钳 300–1000 ms；Fixed 默认 1430 ms；WinCU：默认 0.25 s；Self-Op：0.2 s | <120 px: 180–260 ms；120–300 px: 300–450 ms；>300 px: 500–900 ms |
| 点击前停顿 | WinCU：hover 有 `dwell_ms` 停留；cua：chip 0.1 s 等待；未见统一"点击前停顿"常量 | 到达后 60–120 ms 停顿再按下，模拟人眼确认 |
| 按下缩放（压扁） | cua：PRESS 0.09（约收缩 9%），进入 0.05 s、释放弹簧 0.22 s；WinCU 隐藏绽放 1.15×（反向放大） | 按压态缩放到 0.85–0.92，0.04–0.06 s 内压下，0.18–0.25 s 弹回 |
| 涟漪扩散 | cua：RIPPLE_SECS 0.52；半径 8→52 px，三次 ease_out，线宽 4·(1-k)+1，alpha 0.75·(1-k)；Skyvern：点击环 0.4 s，0.5→2.5 倍，600 ms 后移除 | 涟漪 350–520 ms，半径 40–55 px，alpha 0.6–0.75，扩散 ease_out cubic |
| 轨迹拖尾 | cua：0.18 s、26 步、头宽 12/尾宽 2、alpha 0.38；Skyvern：6 px 点、8 px 间隔、0.8 s 淡出、上限 120 粒；WinCU：deque `TRAIL_LENGTH` | 拖尾 0.15–0.25 s，18–26 步，头部 10–12 px，alpha 0.35–0.4 |
| 空闲自动隐藏 | cua：180 ms 淡出；WinCU：两段式（chip 先隐，光标绽放 1.15× 后收缩），阈值可配 | 空闲 1.5–3 s 先隐名称 chip，2.5–5 s 光标整体淡出；隐藏前 0.2–0.25 s 轻微绽放作为提示 |
| 悬浮呼吸 | cua：4 s 循环、摇摆 3.3 pt、浮沉 3.9 pt、倾角 2.5° | 4 s 循环，±2.5–3.5 pt 摇摆/浮沉，倾角 ≤3° |
| 标签 chip | cua：0.1 s 等待、0.5 s 保持、约 1 s 淡出；WinCU：pill 圆角、按 label 显隐收缩 | chip 保持 0.4–0.6 s，淡出 0.6–1.0 s |
| 帧节拍 | cua：约 125 Hz（8 ms）；WinCU：16 ms tick、50 ms 状态轮询；Skyvern：跟随 evaluate 调用 | 渲染 60–120 Hz；状态轮询 30–60 ms |

---

## 6. 并发锁粒度对照表（源码实测 vs 建议值）

| 锁粒度 | 源码实测（项目 / 机制 / 出处） | 现状与建议 |
|---|---|---|
| 会话 / Agent 级分区 | cua：`RenderMap` 按 `SessionId` 分键，每会话独立 `RenderState`，跨线程命令走 channel，会话结束 hook 清理（overlay.rs）；WinCU：单 Agent + 状态文件 + 独立覆盖层进程 | 【源码实测】多 Agent 并发时按会话隔离视觉状态与生命周期，避免互相 last-writer-wins |
| 窗口 HWND 级指针通道 | cua：输入按目标窗口 Guard（delivery.rs / inject.rs）；WinCU：PostMessage 按点取 HWND 再发消息（mouse.py）；PostMessage/UIA 不共享系统全局指针 | 【源码实测】后台消息点击天然不抢全局光标；同 HWND 上并发消息仍需串行化避免消息交错 |
| 应用级键盘焦点锁 | 未见开源源码实现：cua 前台档需 `SetForegroundWindow` 切换；MWB 维护修饰键状态机；未见"按应用持有焦点写锁"的抽象 | 【建议值】多 Agent 同屏时，对目标应用持写锁：按键序列/拖拽在同一应用内原子提交，避免跨应用抢焦点；锁键建议 `(app_id, hwnd)` |
| 区域矩形冲突检测 | 未见开源源码实现：没有读到屏幕矩形相交检测、占用登记一类机制 | 【建议值】登记各 Agent 正在操作的矩形 `(x,y,w,h)`，新动作前做矩形相交判定；相交即排队或拒绝；背景窗口区域可放宽，前台/弹窗区域从严 |
| 输入通道互斥 | cua：后台（PostMessage/UIA/MSAA）与前台（SendInput）路径按 Guard 分离；WinCU：PostMessage 默认、pyautogui 兜底 | 【源码实测】同一动作不要同时走消息档与 SendInput 档；兜底切换需恢复被挪动的真实指针（WinCU 有 `_save_real_pos/_restore_real`） |
| 流屏 / 单通道 | E2B：一个沙箱同时只允许一路流屏；Bytebot：单沙箱 VNC 会话 | 【源码实测】共享显示资源需单写者约束 |

---

## 7. 机制本质辨析（避免误判的关键结论）

1. **浏览器 DOM 光标 ≠ OS 级光标**：DOM 高亮/箭头元素是页面位图的一部分（注入 div/span，`z-index` 顶格、`pointer-events: none`）；OS 光标由窗口管理器按系统指针位置绘制。前者失效不影响系统指针，后者移动会直接带动用户当前焦点。
2. **后台消息点击 ≠ 真后台独立输入**：
   - `PostMessage`/`SendMessage` 投递到窗口消息队列，可达后台窗口，但消息可能被窗口类丢弃（cua 有静默丢弃矩阵），且对自绘控件/DirectUI/加速渲染不一定生效。
   - UIA/MSAA 事件注入可达后台控件，受控件可访问性支持度限制。
   - 合成指针设备/过滤驱动 send 走系统输入队列，能力最接近"真后台独立输入"，但仍需前台/权限配合，且不制造第二个系统光标。
3. **隔离边界三档**：消息队列（不切前台，仍在同一桌面会话）→ 合成指针/驱动（系统队列，单指针）→ 容器/VM（独立输入栈，宿主机不可见）。能力从左到右隔离度递增、对宿主机干扰递减。
4. **同屏多光标**：用户态 SendInput / PostMessage 都做不到 OS 级第二光标；必须过滤驱动/Raw Input 按设备追踪并自绘，或直接在隔离桌面/VM 内实现。
5. **可见特效不等于真实输入**：cua、WinCU、Skyvern、browser-use 的视觉层都可独立于动作通道实现；评审时应把"画了什么光标"和"消息落到了哪里"分开核验。

---

## 8. 证据缺口与未决项

- OpenAdapt：回放执行器（桌面动作最终调用）未逐行读到源码，物理指针分类待复核。
- OpenInterpreter：旧 Python Computer 工具源码未读到；当前主分支为 Rust 分叉，OS mode 实际动作路径建议复核其桌面模块。
- browser-use 1.x：经典 DOM JS 已移除，CDP overlay 路径仅读到文档级描述。
- E2B / Bytebot：输入在沙箱内的具体 X11 调用由 nut-tree/libnut 封装，库内未逐行展开；隔离边界与 SDK 动作分类已核实。
- 应用级焦点锁、区域矩形冲突检测：开源项目中未发现现成实现，第 6 节相应条目为建议设计，非源码结论。
