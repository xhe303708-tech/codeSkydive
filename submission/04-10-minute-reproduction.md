**赛道：** 第九届传智杯 · AI 创新应用挑战赛（个人赛 / Vibe Coding）

**验证平台：** Windows 11 x64

**记录时间：** 2026-12-27

**角色：** 本指南覆盖 Windows 端构建与验证；codeSkydive 整体软件还包含 macOS 端与共享 Node.js 服务，macOS 在最后作已有平台与公开基准对照。

# 第1章　范围与环境

## 1.1 范围

本指南在 Windows 11 上从源码构建 codeSkydive 的 Rust helper 与 WinUI 3 应用，启动本地服务，并在 10 分钟内完成协议、执行与反馈的关键核验。macOS 只作为已有平台与公开基准在末尾单列，不参与 Windows 的构建与运行结果。

首次下载 .NET、Windows App SDK 与 Rust crates 的时间取决于网络；依赖缓存就绪时，构建与测试通常在数分钟内完成。下面的 10 分钟流程以缓存就绪为前提。当前公开仓库与视频尚待参赛者提交，本指南中的 `<仓库地址>` 在仓库创建后替换。

## 1.2 环境

| 项目 | 要求 | 本次环境 |
|---|---|---|
| 操作系统 | Windows 11 x64 | Windows 11 x64 |
| PowerShell | 7 推荐，5.1 可运行基本命令 | 可用 |
| Node.js | 20 或更高 | v25.9.0 |
| npm | 随 Node 提供 | 11.12.1 |
| .NET SDK | 10 | 10.0.405 |
| Rust | stable MSVC 工具链 | cargo 1.98.1 |
| MSVC Build Tools | Windows SDK 与 linker | 可用 |
| WebView2 Runtime | Windows 11 通常自带 | 可用 |
| Git | 克隆与查看历史 | 2.53.0 |
| 模型 API | 内置 Agent 交互需要模型与 API Key | 由使用者配置 |

## 1.3 完成标准

完成后应能观察到：WinUI 3 应用与 Rust helper 可启动；`/health` 返回版本与模型信息；`doctor` 检查通过；命令栏可展示原始指令与结果；计算器应用内点击与任务栏图标点击均完成并显示统一的 DSH CUA 反馈；`node test/run.js`（或 `npm test`）、`npm run typecheck`、`cargo test --manifest-path native-win/Cargo.toml` 与 `.\app-win\build.ps1` 通过。

# 第2章　从源码构建

## 2.1 获取源码与 Node 依赖

```powershell
git clone <仓库地址> codeSkydive
cd codeSkydive
npm ci
```

如果已经在本地仓库中复现，可跳过 `git clone`，直接在仓库根目录执行后续命令。

## 2.2 构建 Rust 原生执行器

```powershell
$env:Path = "$env:USERPROFILE\.cargo\bin;$env:Path"
cargo build --release --manifest-path native-win/Cargo.toml
```

预期产物为 `native-win\target\release\codeskydive-native.exe`。如果 Cargo 不在 PATH 中，先执行第一行；本机测试也使用 `%USERPROFILE%\.cargo\bin\cargo.exe` 的绝对路径运行过同一命令。

## 2.3 构建 Windows 桌面端

```powershell
.\app-win\build.ps1
```

脚本还原依赖、构建 Release|x64，并发布自包含应用到 `app-win\build\codeSkydive.exe`。如果执行策略阻止脚本：

```powershell
powershell -ExecutionPolicy Bypass -File .\app-win\build.ps1
```

当前实测结果：Restore 最新，Release 构建 **0 错误、42 个既有分析器警告**，发布成功。

## 2.4 构建检查点

构建完成后应存在 `codeSkydive.exe`、`codeskydive-native.exe` 与发布目录中的 WinUI 资源。如果失败，先确认 .NET 10、NuGet 访问、MSVC linker 与 Windows SDK；若 Rust 构建失败，先运行 `rustup show` 确认 MSVC 工具链。

# 第3章　启动与自检

## 3.1 启动应用

```powershell
.\app-win\build\codeSkydive.exe
```

首次启动可能进入引导或服务设置。进入 HUD 后，托盘应显示服务状态；当前本机观测中，启动开场约 0.686 s 出现，约 2.4 s 移交 HUD（见第 5 章）。

## 3.2 检查服务与原生执行器

```powershell
Invoke-RestMethod http://127.0.0.1:18790/health
node bin/codeskydive.js doctor
```

`/health` 应返回 `name`、`version`、`versionLabel`、模型与服务状态；`doctor` 应能检查 helper、桌面会话、完整性级别、UIA 与截图探针。如果服务没有自动启动，在仓库根目录手动启动：

```powershell
node bin/codeskydive.js serve --port 18790
```

再回到托盘 → 设置 → 服务，确认 Service home 指向仓库根目录（包含 `bin\codeskydive.js`）。

## 3.3 协议与工具边界

服务在 `http://127.0.0.1:18790/mcp` 提供 MCP（Streamable HTTP），也可通过 `node bin/codeskydive.js mcp` 使用 stdio。任意 MCP 客户端都可以按如下边界调用：

| 工具 | 作用 | 关键点 |
|---|---|---|
| `observe` | 返回应用的无障碍树、元素索引、可选截图与 `capture_id` | 不移动焦点与指针；索引可被 `act` 使用 |
| `act` | 一次执行整段步骤计划 | 步骤可包含 click、type、key、scroll、drag、locate_click、wait；可带 `until`、`capture_id` |
| `list_apps` 等发现工具 | 按需发现应用专属能力 | 通过 `search_actions`、`get_action_guide`、`execute_action` 使用 |

验证时优先看 `act` 返回的 `effect`、`events[].effect`、`route`、`evidence` 与 `hint`；`ok: true` 只说明计划调用完成，计划级 `effect` 才是结果语义。

# 第4章　关键功能验证

## 4.1 计算器：应用内元素点击

1. 打开计算器并固定到任务栏；在 HUD 中提交“在计算器中点击 9”。
2. 期望：`act` 在计算器应用内完成元素点击；结果卡显示原始指令与结果；DSH CUA 指针与目标框定位在计算器窗口，而不是桌面其他窗口。
3. 检查：事件中元素步骤带 `window` 与 `window_frame`；`result` 的 `effect` 为 `confirmed` 或明确原因；如果目标被遮挡或过期，应返回相应 `hint`，而不是无说明地重试。

## 4.2 任务栏：真实 shell 点击

1. 在 HUD 中提交“点击任务栏的计算器图标”。
2. 期望：任务栏图标被真实激活；DSH 目标框落在 `Shell_TrayWnd` 区域；点击不会把前台切回旧窗口。
3. 检查：Windows helper 将任务栏别名解析到 `Shell_TrayWnd`；左键单击走真实 shell click，而不是只产生 UIA 选择态。

## 4.3 结果与反馈

1. 观察结果卡是否保留原始指令、运行状态与最终结果；失败时是否显示原因（例如需要前台、权限、目标过期）。
2. 观察 DSH CUA 指针、按压/波纹、目标边框与提示条是否来自同一套动画器，而不是重复绘制。
3. 观察启动页、命令栏与结果卡的状态是否一致；启动失败或服务未就绪时应给出可恢复状态。

## 4.4 本地快速路径

提交一个明确的“打开记事本”。服务日志中应看到本地快速路径完成；本机观测为 0 模型轮次、0 tool calls、5 ms 收尾。包含后续动作或复杂条件的句子应交给 planner，而不是被快速路径误处理。

# 第5章　十分钟流程与数据

## 5.1 十分钟时间安排

| 时间 | 动作 | 应看到的结果 |
|---|---|---|
| 0:00–1:00 | `git status`、`git log --oneline -5`、`package.json` | 源码、历史与版本可见 |
| 1:00–2:30 | `npm ci`、Rust release 构建 | 依赖与 `codeskydive-native.exe` 就绪 |
| 2:30–3:30 | `.\app-win\build.ps1` | Release|x64 构建 0 错误，生成 `codeSkydive.exe` |
| 3:30–4:30 | 启动应用；`/health`；`doctor` | 启动页 → HUD；版本、helper 与权限探针可见 |
| 4:30–5:40 | 计算器应用内点击 | 结果卡与 DSH 目标框位于计算器窗口 |
| 5:40–6:40 | 任务栏图标点击 | 图标被真实激活，DSH 框位于任务栏 |
| 6:40–7:10 | 纯打开记事本 | 本地快速路径，0 模型轮次 |
| 7:10–8:20 | `cargo test --manifest-path native-win/Cargo.toml` | 105 通过，0 失败 |
| 8:20–9:40 | `node test/run.js`、`npm run typecheck` | Node 1343 项、0 失败；TypeScript 通过 |
| 9:40–10:00 | 保存终端摘要、截图或录屏 | 形成可核对的复现记录 |

## 5.2 Windows 当前数据

| 项目 | 结果 |
|---|---|
| Node 全量测试 | 1343 项，1336 通过，7 跳过，0 失败 |
| TypeScript | 通过 |
| Rust helper | 105 通过，0 失败 |
| WinUI Release | 0 错误，42 个既有分析器警告 |
| 启动开场 | 约 0.686 s 出现，约 2.4 s 移交 HUD |
| 纯打开记事本 | 0 模型轮次、0 tool calls、5 ms 收尾 |
| 目标框 | `Progman` `1920×1080`；计算器 `198,359,322,534`；任务栏 `0,1032,1920,48` |

## 5.3 macOS 公开基准（仅作对照）

| 指标 | 结果 | 口径 |
|---|---|---|
| Mac 日常任务 | codeSkydive 10/10、中位 5.3 s；Skydive 9/10、10.2 s；Freefall 4/10、14.7 s | 10 项任务、独立回读 |
| 同任务分步 computer use | 3 vs 7 轮；19.6 s vs 22.9 s；$0.17 vs $0.43 | macOS、4 次 |
| 四模型 × 三工具 | 108 次运行全部通过；中位 12.2 s / 21,857 tokens；agent-desktop 18.9 s / 73,378；Cua Driver 38.8 s / 228,887 | 独立回读 |
| 本地 grounding | 20/20 命中；流式 557 ms、非流式 692 ms | Qwen4，20 个按钮 |

macOS 数据与本指南的 Windows 构建、测试与运行核验相互独立。

# 第6章　故障排查与记录

## 6.1 故障排查

| 现象 | 检查 |
|---|---|
| Cargo 找不到 | 将 `%USERPROFILE%\.cargo\bin` 加入 PATH；确认 MSVC 工具链 |
| WinUI 构建失败 | 确认 .NET 10、Windows App SDK、NuGet 与 Windows SDK |
| `/health` 无响应 | 检查 Service home、端口占用或手动 `serve --port 18790` |
| `doctor` 提示权限/完整性 | 从已登录的交互式 Windows 桌面启动；查看 helper 的权限与完整性输出 |
| 应用内点击返回 `needs-focus` | 目标可能需要短时前台；确认策略、用户活动和窗口完整性 |
| 任务栏点击无效 | 确认目标解析为 `Shell_TrayWnd`，使用当前构建；检查任务栏图标可见 |
| DSH 目标框缺失或落错窗口 | 检查步骤是否携带 `window`/`window_frame`、DPI 与是否残留旧动画器 |
| 结果卡无反馈 | 检查服务是否运行、HUD 是否连接、事件是否包含 `effect` 与 `hint` |
| 部分测试被跳过 | 查看测试自身的平台/条件判断；当前 7 项跳过属预期条件 |

## 6.2 保存的证据

复现完成后保存：构建与测试终端摘要（含退出码）、`/health` 与 `doctor` 输出、启动页/HUD/结果卡/DSH 目标框截图或录屏、`git status` 与 `git log --oneline`，以及失败时的原始错误与复现步骤。分享前移除 API Key、UID、手机号、Token 与私人路径。

## 6.3 复现边界

Windows 结果来自当前工作区的自动化构建、测试与 `docs/research/` 本机验证，受机器、DPI、任务栏位置、应用版本与模型状态影响。macOS 公开基准不代表 Windows 性能；公开仓库、演示视频与门户提交仍由参赛者本人完成，未完成前不声称已经提交。
