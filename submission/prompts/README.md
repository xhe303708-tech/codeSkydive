# Prompt 链与快照索引

**统一口径：** `00` 保存原始证据链与导航；`01`–`04` 每份依次包含“1. 用户 Prompt → 2. 实现 → 3. 当前验证 → 4. 结论 → 附录：用户原始消息（未改写，证据留存）”。第 1 节为用户 Prompt（由原始口述整理），**不冒充历史对话**；逐字原话保留在各文件附录，`00` 与 `evidence/` 继续保存原始证据。

| 文件 | 主题 | 内容 | 对应报告 |
|---|---|---|---|
| [`00-complete-prompt-chains.md`](00-complete-prompt-chains.md) | 三条完整 Prompt 链：A 光标与任务栏；B 启动无响应、HUD 交接与 Material 3；C 版本、更新与入口清理 | 用户 Prompt、AI 可见回复、人工纠偏、对应代码与验收；原始口述见各快照附录 | 第 2.1–2.3 节 A/B/C |
| [`01-cursor-taskbar-animator.md`](01-cursor-taskbar-animator.md) | 应用内光标、任务栏与统一 DSH 反馈 | 用户 Prompt + 诊断/实现/验证 + 原始口述附录 | 第 2.1 节 A |
| [`02-launch-intro-material.md`](02-launch-intro-material.md) | 启动页：从“AI 味”到克制的动效 | 用户 Prompt + 实现/验证 + 原始口述附录 | 第 2.2 节 B |
| [`03-version-update-remove-whats-new.md`](03-version-update-remove-whats-new.md) | 版本一致性、离线更新与入口清理 | 用户 Prompt + 实现/验证 + 原始口述附录 | 第 2.3 节 C |
| [`04-current-brand-and-mars-voice-removal.md`](04-current-brand-and-mars-voice-removal.md) | 旧版素材与无效语音入口清理（维护性） | 用户 Prompt + 执行/验证 + 原始口述附录 | 第 2.4 节 D |

**用户 Prompt 的整理方式：**

- 保留用户口吻与真实诉求，去掉口语重复、错别字与歧义；
- 用清晰的目标、范围与验收表述替换跳跃式描述；
- 把平台、版本、资源与删除边界写明，避免执行时误删或漏改；
- 逐字原始口述与整理稿分开保存，不把整理稿冒充历史记录。

进一步核对：

- [`../evidence/dsh-session-excerpts.md`](../evidence/dsh-session-excerpts.md)：上一轮 Windows 会话的脱敏文本导出；
- [`../evidence/dsh-session-excerpts.jsonl`](../evidence/dsh-session-excerpts.jsonl)：带时间与序号的机器可读导出；
- [`../evidence/dsh-session-manifest.json`](../evidence/dsh-session-manifest.json)：来源、选择范围与校验信息；
- [`../03-ai-collaboration-report.md`](../03-ai-collaboration-report.md)：AI 协同报告与证据边界。
