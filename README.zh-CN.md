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

**面向任意 MCP Agent 的本地电脑操作执行层。**

codeSkydive 接收一条意图，在本机执行完整的界面计划，并返回可验证的结果。Agent 用一次 MCP 调用提交整段计划，不需要每个点击都回到模型循环。

<p align="center"><img src="submission/assets/architecture.png" width="820" alt="codeSkydive 架构：Agent 通过 MCP 连接 Node.js 服务；服务驱动平台 helper、WinUI 反馈层与桌面、应用或任务栏目标"></p>

## 核心能力

- **意图级 MCP。** 核心协议只有 `observe` 与 `act` 两个工具。一次 `act` 可以包含点击、输入、按键、滚动、拖拽与条件等待。
- **可验证执行。** 每一步返回效果而不是只有 `ok`：`confirmed`、`partial`、`unverifiable`、`suspected_noop` 或 `refused`。
- **后台优先。** 输入默认走后台，只有目标确实需要时才申请前台输入。高风险目标、高完整性窗口以及用户正在使用的桌面会得到明确拒绝或延后。
- **Windows 原生执行。** Rust helper 通过命名管道使用 codeSkydive 协议，覆盖 UIA、MSAA、Win32 消息、截图、目标解析与输入路由。
- **统一视觉反馈。** 桌面、应用与任务栏共用同一套 CUA 覆盖层，显示指针、按压反馈、目标边框与提示。反馈不是动作的前置条件。
- **本地优先的定位。** 元素、文本与本地视觉路径优先于远端模型；密码字段与凭据界面在云端请求之前 fail-closed。

## 当前 Windows 构建

Windows 产品是共享服务之上的 WinUI 3 外壳：启动页、命令栏、结果卡、设置、托盘、语音输入与 CUA 覆盖层。

<p align="center"><img src="submission/assets/launch-current.png" width="360" alt="codeSkydive Windows 启动页"><br><sub>当前 Windows 启动页。</sub></p>

<p align="center"><img src="submission/assets/settings-model-current.png" width="620" alt="codeSkydive Windows 模型设置"><br><sub>当前 Windows 应用的模型配置界面。</sub></p>

当前构建包含面向真实桌面的可靠性路径：健康检查由 helper 管道读线程直接回复，UIA 与控制操作使用独立工作池；当某个前台输入调用或请求长时间无法完成时，看门狗会重启 helper。因此目标窗口无响应时，不会让语音预检和后续输入无限排队。

## 验证结果

| 检查项 | 命令 | 当前结果 |
|---|---|---|
| Node.js 测试 | `npm test` | 1343 项：1336 通过，7 跳过，0 失败 |
| TypeScript | `npm run typecheck` | 通过 |
| Rust helper | `cargo test --manifest-path native-win/Cargo.toml` | 105 通过，0 失败 |
| WinUI Release | `.\app-win\build.ps1` | 0 错误，42 个分析器警告 |
| Helper 自检 | `node bin/codeskydive.js doctor` | helper、交互会话、UIA 与窗口捕获探针通过 |

helper 管道打开后，直连健康检查为 0.2–0.4 ms。合成的冻结窗口测试中，前台输入调用被挂起，看门狗在 10 秒后重启了 helper。Windows 长任务基准尚未完成，因此这里不报告 Windows 任务成功率。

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
