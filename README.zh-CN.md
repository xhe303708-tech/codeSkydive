<p align="center"><img src="app-win/src/codeSkydive.Win/Assets/codeSkydive.png" width="128" height="128" alt="codeSkydive 图标"></p>

<p align="center"><a href="README.md">English</a> · <b>简体中文</b> · <a href="README.zh-TW.md">繁體中文</a></p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="许可证：MIT"></a>
  <img src="https://img.shields.io/badge/Node.js-20%2B-339933" alt="Node.js 20+">
  <img src="https://img.shields.io/badge/MCP-HTTP%20%26%20stdio-111827" alt="MCP：HTTP 与 stdio">
  <img src="https://img.shields.io/badge/Windows-11-0078D6" alt="Windows 11">
  <img src="https://img.shields.io/badge/macOS-14%2B-000000" alt="macOS 14+">
</p>

# codeSkydive

**说一句，codeSkydive 就替你去做。**

**把自然语言，变成电脑上的真实动作，并带回可验证的结果。**

打开语音或命令栏，直接说你想做什么：“点那个按钮”“输入 12+30”“在 2048 里向左”。AI Agent 理解你的意图并规划步骤，codeSkydive 在你的真实电脑上完成操作、读回变化、告诉你结果。**不用写自动化脚本，不用双手操作鼠标键盘，说一句就行。**

codeSkydive 不是模型，也不是另一个聊天软件。它是给任何 AI Agent 一双真实电脑之手的本地执行层，同时把控制权留在用户手里。

<p align="center"><img src="submission/assets/architecture.png" width="820" alt="codeSkydive 架构：Agent 通过 MCP 连接 Node.js 服务；服务驱动平台 helper、WinUI 反馈层与桌面、应用或任务栏目标"></p>

## 说一句，它就去做

1. **你说。** 打开命令栏，用自己的话说明想要的结果；也可以直接打字。
2. **Agent 理解。** AI Agent 把这句话拆成计划：操作哪个应用、目标是哪一个、按什么步骤执行。
3. **codeSkydive 动手。** 它在真实桌面、应用或浏览器里点击、输入、滚动、拖拽、等待。
4. **结果有据。** 它读回结果，返回 `confirmed`、`partial`、`unverifiable`、`suspected_noop` 或 `refused`，而不只是“已点击”。

## 看它如何工作

下面两段动图都是为本仓库新录制的当前 Windows 构建真实运行画面。

<p align="center"><img src="docs/images/codeskydive-calculator.gif" width="340" alt="codeSkydive 驱动 Windows 计算器：按 Esc，再输入 12+30=，屏幕显示 42"><br><sub><b>计算器 · Windows 原生 helper。</b>codeSkydive 清空显示并输入 <code>12+30=</code>，当前构建读回 <code>42</code>。真实屏幕录制。</sub></p>

<p align="center"><img src="docs/images/codeskydive-2048.gif" width="440" alt="codeSkydive 通过浏览器 CDP 通道在 Microsoft Edge 中玩 2048；12 次方向键让分数从 20 变成 80，并合成 16"><br><sub><b>2048 · 浏览器 CDP 路线。</b>通过 codeSkydive 的浏览器 CDP 通道发送 12 次方向键：分数 20 → 80，并合成出 16。真实浏览器录制。</sub></p>

## 你可以用它做什么

- **通过任意 MCP Agent 操作任何应用。** 连接 Claude Code、OpenCode、DeepSeek Harness 或任意 MCP 客户端，用一句话说明目标；Agent 不需要为每个按钮重新发明一个工具。
- **一句话变成一整段计划。** 打开应用、点击元素、输入文字、按键、滚动、拖拽、视觉定位、条件等待和结果验证，都可以放进一次 `act` 调用。
- **操作真实桌面。** 桌面图标、应用窗口和 Windows 任务栏都是正式目标。原生 helper 用 UIA、MSAA 与 Win32 执行输入，并返回界面发生了什么变化。
- **浏览器也能自动化。** Chromium 页面可以走快速 CDP 路线；不适用的页面回退到真实键盘和鼠标。上面的 2048 动图就是这条路线。
- **处理日常任务。** 计算器和记事本、表单与设置窗口、批量点击、电子表格单元格、文件对话框、2048 这类浏览器游戏，以及各种重复的桌面操作。
- **模型由你选择。** 可以使用本地模型、OpenAI 兼容端点、托管转发服务或 OpenCode CLI；API Key 只保存在本地配置。
- **把控制权留在用户手里。** 默认优先后台输入，需要前台时必须有明确理由。密码字段和凭据界面在发出云端请求前 fail-closed；高风险应用、高完整性窗口以及用户正在操作时会明确拒绝或延后。
- **让操作过程看得见。** 内置的文本/语音命令栏、结果卡和 CUA 光标覆盖层会展示目标、动作与结果；视觉反馈不会阻塞真实输入。

## 用 OpenCode CLI 免费开始

codeSkydive 已对接 **OpenCode CLI**，把它作为内置 Agent 的执行入口。安装 OpenCode CLI 后，在 **设置 → 模型** 中选择它，就可以在命令栏里直接使用它的 **免费模型** 开始体验——无需另外准备 API Key。免费模型的可用范围与额度以 OpenCode 当前提供为准。之后想换模型，可随时切换到本地运行环境或自己的 API 提供方，界面和任务流程保持不变。

## 与其他方案的区别

| | **codeSkydive** | ChatGPT / Operator 这类模型内 computer use | 单步 MCP 电脑操作封装 |
|---|---|---|---|
| 产品形态 | 任意 MCP Agent 可调用的本机执行层 | 由模型驱动的 Agent 产品体验 | 一次暴露一个动作的 MCP 工具 |
| 任务单位 | 一次 `act` 包含多个步骤 | 模型循环：截图 → 思考 → 动作，每次一个动作 | 每个动作一次工具调用 |
| 等待 | 本地条件与超时控制 | 由模型决定下一轮 | 通常交给调用方或模型 |
| 结果 | 五态结果、逐步证据与提示 | 模型自行解读截图 | 通常是简单的成功/失败 |
| 本地验证 | 读回、快照、条件与时间 | 主要依赖模型自述 | 通常留给调用方 |
| Windows 执行 | 基于 UIA、MSAA、Win32 的 Rust helper | 提供方自己的实现 | 取决于封装 |
| 模型选择 | 本地、OpenAI 兼容、托管转发或 OpenCode CLI | 绑定提供方 | 取决于封装 |
| 免费开始 | OpenCode CLI 免费模型 | 提供方应用或账号 | 取决于封装 |
| 客户端 | 任意 MCP 客户端 | 绑定提供方的应用/API | 任意 MCP 客户端 |

这张表是架构层面的对比，不是经过控制的耗时或成本实测。codeSkydive 不声称替代模型；它给模型一套更安全、可验证的电脑操作能力。下面的数字只来自本仓库当前 codeSkydive 构建的实测。

## 当前 Windows 构建

Windows 产品是共享 Node.js 服务之上的 WinUI 3 外壳：启动页、命令栏、结果卡、设置、托盘、语音输入与 CUA 覆盖层。

<p align="center"><img src="submission/assets/launch-current.png" width="360" alt="codeSkydive Windows 启动页"><br><sub>当前 Windows 启动页。</sub></p>

<p align="center"><img src="submission/assets/settings-model-current.png" width="620" alt="codeSkydive Windows 模型设置"><br><sub>当前 Windows 应用的模型配置界面。</sub></p>

helper 面向真实桌面做了可靠性处理：健康检查由管道读取线程直接回复，UIA 与控制操作使用独立工作池；当前台输入调用或请求长时间无法完成时，看门狗会重启 helper。无响应的目标窗口无法再让语音预检和后续输入无限排队。

## CUA 与实机测试

| 检查或演示 | 证明了什么 | 结果 |
|---|---|---|
| 计算器，原生 helper | 在真实 Windows 应用上完成点击/键盘投递与回读 | `12+30=` → **42**；上方动图 |
| Edge 中的 2048，浏览器 CDP 路线 | 通过 codeSkydive 的 CDP 通道发送浏览器键盘输入 | 12 次移动；分数 **20 → 80**；合成 **16** 方块；上方动图 |
| CUA 反馈测试套件 | 目标绑定、光标覆盖层与任务栏目标 | `test/cua-animator-ui.test.js`、`test/cua-objects*.test.js`、`test/win-taskbar.test.js` 在全量套件中通过 |
| 冻结窗口看门狗 | 卡住的前台输入调用不会拖死 helper | 合成测试：前台输入锁卡住 **10 s** 后 helper 自动重启 |
| Node.js 套件 | 服务、Agent、执行器、语音、平台与回归 | **1343 项 — 1336 通过，7 跳过，0 失败** |
| TypeScript | 服务类型 | **通过** |
| Rust helper | Windows 原生执行 | **105 通过，0 失败** |
| WinUI Release | Windows 产品构建 | **0 错误，42 个分析器警告** |
| Helper 自检 | 桌面会话、UI Automation 与窗口捕获 | helper、交互会话、UIA 与捕获探针通过 |

helper 管道打开后，直连健康检查为 **0.2–0.4 ms**。Windows 长任务基准尚未完成，因此这里不报告 Windows 任务成功率。完整的机器可读数据与文档证据位于 `submission/` 与 `test/`。

## 快速开始

环境要求：Node.js 20 或更高、Rust stable MSVC 工具链、.NET SDK 10 与 Windows SDK。macOS 应用位于 `app/`，在 macOS 上用 Xcode 构建。

```powershell
git clone https://github.com/xhe303708-tech/codeSkydive.git
cd codeSkydive
npm ci
cargo build --release --manifest-path native-win/Cargo.toml
.\app-win\build.ps1
.\app-win\build\codeSkydive.exe
```

服务通过 Streamable HTTP 在 `http://127.0.0.1:18790/mcp` 提供 MCP，也可用 `node bin/codeskydive.js mcp` 使用 stdio。检查运行中的安装：

```powershell
Invoke-RestMethod http://127.0.0.1:18790/health
node bin/codeskydive.js doctor
```

## 仓库目录

| 路径 | 内容 |
|---|---|
| `src/` | 共享 Node.js 服务：MCP 契约、计划、调度、等待、验证、语音、模型提供方与本地定位 |
| `native-win/` | Windows Rust helper：UIA/MSAA/Win32 执行、捕获、输入安全与工作池 |
| `app-win/` | WinUI 3 Windows 应用及安装脚本 |
| `native/`、`app/` | macOS helper 与应用 |
| `test/` | 单元、集成与 Windows 桌面测试套件 |
| `docs/` | 执行器契约、平台说明与研究记录 |
| `submission/` | 技术文档、复现指南、AI 协同报告与 Prompt 证据 |

## 文档

- [技术文档](submission/02-technical-document.md)
- [10 分钟复现指南](submission/04-10-minute-reproduction.md)
- [Windows 执行器契约](docs/windows-executor.md)
- [原生执行器契约](docs/native-executor.md)
- [AI 协同与 Prompt 证据](submission/03-ai-collaboration-report.md)

## 许可证

MIT。第三方组件与署名见 [NOTICE.md](NOTICE.md)。
