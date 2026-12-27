# codeSkydive 提交材料包（跨平台）

**项目：** codeSkydive — 面向任意 AI Agent 的本地电脑操作执行层与统一可视化反馈  
**赛道：** 第九届传智杯 · AI 创新应用挑战赛（个人赛 / Vibe Coding）  
**版本：** semver `0.0.1`；界面与提交标签 `比赛测试版本 0.01`  
**公开仓库：** <https://github.com/xhe303708-tech/codeSkydive>（`main`，2026-12-27 已推送）  
**文档重写日期：** 2026-12-27

codeSkydive 是覆盖 **macOS 与 Windows** 的跨平台软件：两端共享 Node.js 服务、意图级协议、结果契约与调度/验证逻辑，各自提供原生执行和桌面界面。本次提交包以 **Windows 11 x64** 的新增开发、构建与验证作为主要可复现证据，同时保留 macOS 已有平台、共享模块与公开基准的整体说明；两平台数据分开呈现。`submission/` 下的 Markdown 源文档已于 2026-12-27 整体重写，对应的 Word/PDF 已按本版重新生成。

名称说明：仓库、可执行文件和证据链沿用 `codeSkydive`；对外文档明确其为独立项目，与 OpenAI Skydive 无关联，`Skydive` 仅在公开基准中作为外部对照名称出现。改仓库名、命名空间与二进制会破坏现有构建和复现证据，因此不在本次文档改版中混做。

## 当前结论

- **意图级 MCP：** `observe` + `act`；一次 `act` 执行整段计划，`wait` 是步骤/条件，`reset` 是请求收尾，不是额外 MCP 工具。
- **可验证执行：** `confirmed / partial / unverifiable / suspected_noop / refused` 五态 `ActionResult`，配合快照验证、条件等待、`capture_id` 与快照/所有权约束。
- **Windows 原生执行：** Rust helper 覆盖 UIA/MSAA/Win32、目标解析、输入路由与安全边界；任务栏使用真实 shell click。
- **统一 CUA 反馈：** 桌面、应用、任务栏共用 DSH 动画器；反馈不阻塞输入，任务栏最小高度补丁 80→40。
- **工程验证：** Windows 当前构建通过 Node、TypeScript、Rust 与 WinUI Release 验证。

## 主要验证数据

**Windows 当前验证（2026-12-27 实跑）**

- Node 全量测试：1343 项，1336 通过，7 跳过，0 失败
- TypeScript 类型检查：通过
- Rust helper：105 通过，0 失败
- WinUI Release：0 错误，42 个既有分析器警告
- 启动开场约 0.686 s 出现、约 2.4 s 移交 HUD；纯打开应用 0 模型轮次、0 tool calls、5 ms 收尾
- 提交前扫描未发现真实 API Key、私钥或私人路径

**macOS 公开基准（仅作对照）**

- 10 项 Mac 日常任务：10/10，中位 5.3 s；Skydive 9/10、10.2 s；Freefall 4/10、14.7 s
- 同任务分步 computer use：3 vs 7 个模型轮次；19.6 s vs 22.9 s；$0.17 vs $0.43
- 四模型 × 三工具 108 次运行全部通过；中位 12.2 s / 21,857 tokens

## 当前未完成项

- 5–8 分钟比赛演示视频尚未录制；
- 门户最终提交与回执尚未完成；
- 本轮 helper 卡死修复已进入公开仓库，最新 Rust 测试为 105 项；四份主报告虽已同步测试数字，但修复的具体验证过程尚未补写，正式上传前需补充并再次重新生成；
- 答辩演示与产品说明仍是上一版生成稿，最终提交前需复核；
- 审计发现的 `design/icon/` 旧橙色 macOS 图标源尚未重建（不在 Windows 比赛提交包内）。

## 文件索引

| 文件 | 内容 |
|---|---|
| [`00-requirements-analysis.md`](00-requirements-analysis.md) | 官方要求、赛道判断与当前提交状态 |
| [`01-project-declaration.md`](01-project-declaration.md) | 项目申报书：定位、创新、实现、验证与边界 |
| [`02-technical-document.md`](02-technical-document.md) | 技术文档：协议、验证、Windows 执行、CUA 与数据对照 |
| [`03-ai-collaboration-report.md`](03-ai-collaboration-report.md) | AI 协同：核心迭代、人机边界、审计与证据 |
| [`04-10-minute-reproduction.md`](04-10-minute-reproduction.md) | Windows 10 分钟构建、启动与核验 |
| [`05-demo-video-script.md`](05-demo-video-script.md) | 7:45 演示视频分镜与旁白（待录制） |
| [`06-defense-outline.md`](06-defense-outline.md) | 15 页答辩结构、讲稿要点与问答 |
| [`07-submission-checklist.md`](07-submission-checklist.md) | 提交前核对清单与最终 30 分钟顺序 |
| [`DESIGN.md`](DESIGN.md) | 参考 PDF、GitHub/公开规范与版式规则 |
| [`prompts/00-complete-prompt-chains.md`](prompts/00-complete-prompt-chains.md) | 三条完整 Prompt 链：用户 Prompt、AI 可见回复、人工纠偏与验收 |
| [`prompts/`](prompts/) | 用户 Prompt、原始口述附录与对应实现记录 |
| [`evidence/`](evidence/) | DSH 脱敏会话导出与校验清单 |
| [`assets/`](assets/) | 当前 logo、架构图与当前 Windows 截图 |

## 生成的文档

2026-12-27 已按本轮 Markdown 重新生成四份主报告：申报书 PDF 11 页、技术文档 PDF 18 页、AI 协同报告 PDF 9 页、复现指南 PDF 9 页，并生成同名 Word 文件；生成内容包含最新 Rust 105 项测试数据。答辩 PPT/PDF 与产品说明仍是上一版生成稿，需最终复核；`codeSkydive-dsh-session-evidence.pdf` 为独立的 12 页脱敏会话证据，未改。

## 快速验证

```powershell
npm test
npm run typecheck
cargo test --manifest-path native-win/Cargo.toml
powershell -ExecutionPolicy Bypass -File .\app-win\build.ps1
```

## 提交前必须完成的最终事项

1. 核对公开仓库 <https://github.com/xhe303708-tech/codeSkydive>：未登录浏览器可读，`main` 为默认分支；
2. 5–8 分钟 MP4 演示视频及可访问链接；
3. 核对最终 PDF/Word 的封面、目录、页数与图表，以及门户中的赛道、组别和表单字段；
4. 核对报名 UID 对应的实际提交页面，完成门户提交并保存回执。
