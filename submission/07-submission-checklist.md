**核对日期：** 2026-12-27

**提交范围：** codeSkydive 整体软件（macOS + Windows）；本次新增开发与验证以 Windows 11 x64 为主，macOS 作为已有平台与公开基准对照

# 第1章　官方要求与本包状态

| 官方要求 | 本包对应材料 | 当前状态 | 提交前动作 |
|---|---|---|---|
| 公开 GitHub/Gitee 仓库或评审访问权限 | <https://github.com/xhe303708-tech/codeSkydive> | **已完成**：`main` 已推送，公开可读 | 提交前确认未登录浏览器可读 |
| 完整细粒度 Git 历史 | 提交历史 + `submission/` | **已完成**：本轮按功能拆分为 22 个提交，不改写日期 | 核对 `git log` 与无登录访问权限 |
| AI Prompt 快照，至少 3 个核心迭代 | `prompts/00`–`04`、`evidence/`、`03-ai-collaboration-report.md` | **文字材料已齐**：01–04 第 1 节为整理后的用户 Prompt，附录逐字保留原始口述 | 按门户要求核对格式并上传 |
| README、10 分钟复现、依赖与环境 | 根 `README.md`、`app-win/README.md`、`04-10-minute-reproduction.md` | **已写入公开仓库**：Windows 路径与复现步骤已写 | 提交前用无登录浏览器确认 |
| 5–8 分钟 MP4，≥1080p，普通话，≥2 分钟 AI 协同 | `05-demo-video-script.md` | **未完成**：尚无比赛成片 | 录制当前 Windows 真实画面与 AI 协同过程并上传 |
| 技术文档 ≤30 页 | `02-technical-document.md`、Word/PDF | **已重新生成并核对**：技术文档 PDF 18 页；四份主报告 Word/PDF 已更新 | 提交前打开最终文件核对封面、图表、页码与页数 |
| AI 使用、资源引用与原创性 | `03-ai-collaboration-report.md`、`NOTICE.md`、`LICENSE` | **已提供并生成** | 核对引用 |
| 报名信息 | 门户报名记录 | **已由本人在门户确认** | 完成门户提交 |

# 第2章　范围、数据与审计口径

codeSkydive 是 macOS + Windows 跨平台软件，两端共享 Node.js 服务、意图级协议、结果契约和调度/验证逻辑。本次新增执行层与产品实现的构建、回归和真实桌面验证在 Windows 11 x64 完成；Windows 数据与 macOS 已有平台/公开基准分开标注：

- **Windows 当前验证（2026-12-27 实跑）：** Node 1343 项 / 1336 通过 / 7 跳过 / 0 失败；TypeScript 通过；Rust 105 通过；WinUI Release 0 错误、42 个既有分析器警告；启动约 0.686 s 出现、约 2.4 s 移交 HUD；纯打开应用 0 模型轮次、5 ms 收尾。
- **macOS 公开基准（仅作对照）：** 10 项 Mac 日常任务 10/10、中位 5.3 s；同任务分步 computer use 对照 3 vs 7 轮、19.6 s vs 22.9 s、$0.17 vs $0.43；四模型 × 三工具 108 次运行的中位结果 12.2 s / 21,857 tokens 等。

提交前审计结果：

- `ui-previews/`、`demos/recordings/`、`vendor/cua-animator/*.pdb` 与含本机路径的 `测试审核报告-*.md` 已加入 `.gitignore`，不在 Git 待提交列表；
- 12 份 `docs/` 内部文档中的本机用户路径已脱敏；站点旧橙色 logo 与 favicon 已替换为当前蓝紫花形标识；
- 密钥/私钥/私人路径扫描未发现真实密钥；剩余 `Administrator` 字样为 Windows 权限与角色文案；
- 遗留项：`design/icon/` 中用于 macOS 打包的旧橙色图标源仍是历史图形，不在 Windows 比赛提交包内；如统一全仓库品牌，需在 macOS 环境重做并验证。

不要把 macOS 数据写成 Windows 结果；不要把 Windows 版本的测试数量写成任务成功率。

# 第3章　仓库与最终构建

当前分支 `main` 跟踪 `origin/main`，工作区干净；公开仓库为 <https://github.com/xhe303708-tech/codeSkydive>。本轮按功能拆分为 22 个提交（2026-12-27），未改写历史日期。检查命令：

```powershell
git status --short
git diff --stat
npm test
npm run typecheck
cargo test --manifest-path native-win/Cargo.toml
powershell -ExecutionPolicy Bypass -File .\app-win\build.ps1
```

提交已按真实功能组织：基础服务与协议、agent 与执行器、本地模型与语音、CUA 反馈、Windows 原生执行与安全、WinUI 与 macOS 应用、测试、设计、站点、文档与提交材料。不要改写历史日期、伪造测试输出，或把构建目录、缓存、临时截图加入 Git。提交前扫描密钥与私人路径：

```powershell
git grep -n -I -E "sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}" -- . ":!node_modules"
```

`submission/` 被根 README 直接链接，最终提交应纳入仓库；它包含交付文档与 Prompt 证据，但不能当作源码仓库的构建目录。

# 第4章　Prompt 与视频

Prompt 材料：`prompts/00-complete-prompt-chains.md`（三条完整链：A 光标与任务栏；B 启动无响应、HUD 交接与 Material 3；C 版本、更新与入口清理；含用户 Prompt、AI 可见回复、人工纠偏与验收）、`01-cursor-taskbar-animator.md`、`02-launch-intro-material.md`、`03-version-update-remove-whats-new.md`、`04-current-brand-and-mars-voice-removal.md`（第 1 节为由原始口述整理的用户 Prompt，第 2 节起为实现与验证，原始口述逐字保留在附录并明确标注未改写）；脱敏证据在 `evidence/`。如果门户要求单独上传文档，需将 Prompt 材料导出为 PDF/Word；若以公开仓库为准，则保持 Markdown 与 `evidence/` 可读。

视频按 `05-demo-video-script.md` 拍摄：目标 7:45，1920×1080、30 fps、MP4、普通话旁白；AI 协同段为 05:05–07:15，约 2 分 10 秒。必须出现当前 Windows 启动页、HUD、结果卡、应用内点击、任务栏点击、失败恢复（stale / suspected_noop / user-busy）与 Windows 数据；macOS 数字带“公开基准”标注；不展示 API Key、UID、手机号与私人路径。Prompt 画面中的逐字口述请使用快照附录或 `evidence/`，不要将整理稿说成逐字原话。

# 第5章　当前文件包状态

| 文件/目录 | 用途 | 状态 |
|---|---|---|
| `00`–`07` Markdown | 要求分析、申报书、技术文档、AI 报告、复现、视频脚本、答辩、清单 | **2026-12-27 已整体重写，并已同步最终数据** |
| `DESIGN.md` | 参考 PDF、GitHub/公开规范与版式规则 | **已重写** |
| `README.md`（submission） | 提交包总览与索引 | **已重写并更新生成状态** |
| `prompts/` | 三条 Prompt 链、四条用户 Prompt 与原始口述附录 | **已更新**，Markdown 可读 |
| `evidence/` | 脱敏会话导出与校验清单 | 已按 38 条消息保存 |
| `codeSkydive-*.docx` / `.pdf` | 申报书、技术文档、AI 报告、复现指南 | **已按本轮 Markdown 重新生成**：PDF 11 / 18 / 9 / 9 页，Word 同源生成 |
| `codeSkydive-defense.pptx` / `.pdf` | 15 页答辩演示 | **上一版生成稿**：需按重写后的答辩提纲复核/重做 |
| `codeSkydive-brief.pdf` | 对外阅读版产品说明 | **上一版生成稿**：最终提交前复核 |
| `codeSkydive-dsh-session-evidence.pdf` | DSH 会话证据 | 已生成：12 页、38 条脱敏消息、5 张截图；与 Prompt 正文的整理稿区分使用 |
| `assets/` | 当前 logo、架构图与当前 Windows 截图 | 当前版本 |
| 公开仓库 | <https://github.com/xhe303708-tech/codeSkydive> | **已完成**：`main` 已推送、公开可读、工作区干净 |
| 视频 | — | **未完成**：5–8 分钟成片尚未录制 |
| 门户提交与回执 | — | **未完成** |

# 第6章　最后 30 分钟顺序

打开 <https://submit.zenloria.cn/submit>，用报名 UID 核对赛道、组别与表单；核对并上传已生成的 PDF/Word、Prompt 与视频；核对页数、文件大小与链接权限；填写作品简介与关键词；保存提交回执与最终截图。

# 第7章　不要做的事

不要把 AI 生成的设想写成已发生的开发过程；不要伪造 Prompt、commit 日期、测试数字或视频；不要把旧版素材与旧截图混入当前展示；不要把 macOS 基准写成 Windows 结果；不要把 `wait`/`reset` 说成 MCP 工具；不要把 CUA 动画说成输入前置条件；不要把 `submission/` 当作源码仓库；不要把 API Key、UID、手机号、Token、私钥或私人路径放进公开仓库；不要把整理后的用户 Prompt 说成逐字原话。
