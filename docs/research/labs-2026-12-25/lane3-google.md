# Lane 3 调研报告：Google DeepMind Gemini Computer Use（2.5 / 3.x / 4）与 Project Mariner

> 调研性质：严格只读。网络信息来自 `general_search` / `web_fetch`；本地代码未做任何修改，未杀进程、未驱动本机鼠标键盘、未跑 live 测试、未调用任何扣费 LLM API。本报告为唯一交付文件。
> 调研时间：2026-12-25（UTC+8）。官方文档页脚标注 “Last updated 2026-10-30 UTC”。
> 阅读约定：**【官方】** = Google 官方文档 / 博客 / 模型卡 / 评测报告 / 官方参考实现；**【第三方】** = 非 Google 来源，仅作旁证并单独标注。

---

## 1. 结论速览

1. **坐标空间：模型返回的是 0–1000 归一化坐标（官方动作表写 0–999），不是像素。** 官方参考实现与官方文档示例的换算公式一致：`px = round(x / 1000 * 截图宽)`、`py = round(y / 1000 * 截图高)`，再由执行端映射到实际视口/物理屏幕。官方文档正文有一句“模型预测按屏幕宽高缩放的像素坐标”的措辞，但动作表参数区间（0–999）、四段语言示例代码与参考实现全部按 0–1000 归一化处理，**实操以归一化公式为准**。
2. **动作空间分两代命名。** Gemini 2.5 Computer Use 预览版及早期 3.x 预览用 legacy 命名（`click_at` / `hover_at` / `type_text_at` / `scroll_document` / `scroll_at` / `key_combination` / `drag_and_drop` 等）；Gemini 3.5 及以后、Gemini 4 的 Interactions API 用新命名（`click` / `move` / `type` / `scroll` / `drag_and_drop` / `hotkey` 等）。两端动作都带 `intent`（推理说明）字段。
3. **观测融合 = 截图（图像）+ 当前 URL / 动作结果（文本 JSON）+ 历史动作；默认不带 DOM 树 / 无障碍树。** 官方评测明确“screenshot-only setting, no accessibility tree was provided to the models”。URL 是在每轮 `function_result` 的文本部分随结果一起回传的。
4. **安全确认是模型内 + 推理期外挂安全服务两层。** 返回的 `safety_decision.decision` 三态：可执行 / `require_confirmation`（需用户确认）/ blocked（阻断）；确认通过后在 `function_result` 里回传 `safety_acknowledgement`。确认动作会增加一次人机往返（阻塞当前步），官方也提供系统指令、`disabled_safety_policies`、`excluded_predefined_functions`、自定义 `yield_to_user` 等机制；减少往返主要靠“准备步骤自动执行、不可逆最终一步才停下确认”的策略与上下文压缩，而不是关闭安全服务。
5. **基准（2.5 CU 10-2025 预览版，官方/模型卡/评测报告口径）：** Online-Mind2Web 69.0%（官方榜）/ 65.7%（Browserbase）；WebVoyager 88.9%（自报）/ 79.9%（Browserbase）；AndroidWorld 69.7%；**OSWorld 当时“OS 级控制尚不支持”**；**ScreenSpot-Pro 在 Google 官方材料中未报告成绩**（无官方数字，不编造）。延迟方面官方称在 Browserbase Online-Mind2Web harness 上为同档最低延迟（图读约 220 秒/次运行，对比 OpenAI ~325s、Sonnet 4.5 ~280s、Sonnet 4 ~290s，图读数值为近似值）。
6. **指定核查的 raw SKILL.md URL 可正常访问（HTTP 200）**，单提交引入、截至核查无后续更新；本次仅只读核查，未安装该 skill。详见第 8 节。
7. **Project Mariner** 是浏览器方向的研究原型：多 Agent 并发（最多 10 个任务）、观察-规划-行动、可随时打断/接管；其后端由 2.5 Computer Use 的若干版本驱动，能力逐步并入 Gemini API 与其他 Google 产品。【第三方】报道其独立服务已于 2026-05-04 停止。

---

## 2. 模型与产品线概览

### 2.1 Gemini Computer Use 模型线【官方】

- **Gemini 2.5 Computer Use**（模型 ID：`gemini-2.5-computer-use-preview-10-2025`）：2025-10-07 公开发布预览，基于 Gemini 2.5 Pro (06-2025) 做后训练以强化 UI 控制；主要面向 Web 浏览器，兼顾移动 UI，**当时未优化 OS 级桌面控制**。来源：官方博客、模型卡。
- **当前 Interactions API 支持的模型**（官方文档“Model versions”节）：`gemini-4-argon`（最强，复杂推理/Agentic UI 工作流）、`gemini-3.8-flash`（推荐用于 computer use）、`gemini-3.5-flash-lite`（低延迟低成本）、`gemini-3-flash-preview`。官方参考实现 `agent.py` 另列 `gemini-3.6-flash`（默认）、`gemini-3.5-flash`、`gemini-3.5-flash-lite`。
- 官方参考实现仓库：`https://github.com/google-gemini/computer-use-preview`（Apache-2.0；文档中另写短链 `google/computer-use-preview`，实际组织名为 `google-gemini`）。
- 【第三方】`ecorpit.com` 称 2.5 预览模型于 2026-07-28 下线，computer use 现跑在 3.x / 4 上；此为第三方口径，未见 Google 下线公告原文，仅作时间线旁证：`https://ecorpit.com/gemini-vs-claude-vs-openai-computer-use-browser-agent-2026/`。

### 2.2 Project Mariner【官方】

- 官方项目页：`https://deepmind.google/models/project-mariner/`
  - 形态：在虚拟机中的浏览器里，用自然语言分派多个 Agent 并发处理研究、规划、录入等任务。
  - 流程：**Observes**（识别页面文本/代码/图像/表单）→ **Plans**（解释目标并给出决策大纲）→ **Acts**（导航与交互，全程同步进展；用户可随时追加提示、停止 Agent 或直接接管）。
  - “Teach and repeat”：任务学会后可在后续以极少输入复现同一流程。
  - 定位：研究原型；页面标注向 Google AI Ultra 订阅用户（美国）开放；“正在把 Mariner 的 computer use 能力带入 Gemini API”。
- 2025-05-20 Google I/O 官方博客：`https://blog.google/innovation-and-ai/models-and-research/google-deepmind/gemini-universal-ai-assistant/` —— Mariner 已扩展为可同时完成最多 10 个任务的 Agent 系统，面向美国 Google AI Ultra 订阅用户；computer use 能力将进入 Gemini API。
- 背景：Mariner 最早随 2024-12-11 Gemini 2.0 发布亮相（受信测试 Chrome 扩展）；2025-05 开放给 AI Ultra 用户。【第三方】The Verge / GIGAZINE / Lumina 报道独立 Mariner 服务于 2026-05-04 停止，技术并入 Gemini Agent / Chrome auto browse / AI Mode：
  - `https://www.gigazine.net/gsc_news/en/20260507-google-shuts-down-project-mariner`
  - `https://lumina-seo.com/blog/google-agent-ai-crawler/`
- 后端关系：官方博客明确“Versions of this model have also been powering Project Mariner, the Firebase Testing Agent, and some agentic capabilities in AI Mode in Search.”（2.5 CU 的若干版本驱动 Mariner 等产品）。

---

## 3. Action space（动作空间）全量清单

### 3.1 新一代 Interactions API（Gemini 3.5 / 3.8 / 4）【官方】

来源：官方文档 “Supported environments” 节，三环境（browser / mobile / desktop）动作表。坐标参数区间均为 **0–999**（归一化到 1000）；除特别注明外每个动作都带 `intent: str`（该步推理说明）。

#### Browser 环境（`ENVIRONMENT_BROWSER`）

| 动作名 | 说明 | 参数 |
|---|---|---|
| `click` | 左键单击 | `x`: int(0-999), `y`: int(0-999), `intent` |
| `double_click` | 双击 | `x`, `y`, `intent` |
| `triple_click` | 三击 | `x`, `y`, `intent` |
| `middle_click` | 中键单击 | `x`, `y`, `intent` |
| `right_click` | 右键单击 | `x`, `y`, `intent` |
| `mouse_down` | 按住鼠标键 | `x`, `y`, `intent` |
| `mouse_up` | 松开鼠标键 | `x`, `y`, `intent` |
| `move` | 移动光标到指定位置（悬停） | `x`, `y`, `intent` |
| `type` | 输入文本 | `text`: str, `press_enter`: bool(可选, 默认 false), `intent` |
| `drag_and_drop` | 从起点拖到终点 | `start_x`, `start_y`, `end_x`, `end_y`（均 0-999）, `intent` |
| `wait` | 暂停执行 | `seconds`: int(可选, 默认 1), `intent` |
| `press_key` | 按键并释放 | `key`: str, `intent` |
| `key_down` | 按住按键 | `key`: str, `intent` |
| `key_up` | 释放按键 | `key`: str, `intent` |
| `hotkey` | 组合键 | `keys`: List[str], `intent` |
| `take_screenshot` | 回传当前截图 | `intent` |
| `scroll` | 在坐标处按方向滚动像素距离 | `x`, `y`(0-999), `direction`: `"up"|"down"|"left"|"right"`, `magnitude_in_pixels`: int(0-999, 可选, 默认 300), `intent` |
| `go_back` | 浏览器历史后退 | `intent` |
| `navigate` | 直接打开 URL | `url`: str, `intent` |
| `go_forward` | 浏览器历史前进 | `intent` |

#### Mobile 环境（`ENVIRONMENT_MOBILE`，Android 优化）

| 动作名 | 说明 | 参数 |
|---|---|---|
| `open_app` | 按名称打开应用 | `app_name`: str, `intent` |
| `click` | 单击 | `x`, `y`, `intent` |
| `list_apps` | 列出可用应用（名称/包名） | `intent` |
| `wait` | 暂停 | `seconds`(可选, 默认 1), `intent` |
| `go_back` | 返回上一屏/页 | `intent` |
| `type` | 输入文本 | `text`, `press_enter`(可选, 默认 false), `intent` |
| `drag_and_drop` | 拖拽 | `start_x`, `start_y`, `end_x`, `end_y`, `intent` |
| `long_press` | 长按 | `x`, `y`, `seconds`(可选, 默认 2), `intent` |
| `press_key` | 按键释放 | `key`, `intent` |
| `take_screenshot` | 截图 | `intent` |

#### Desktop 环境（`ENVIRONMENT_DESKTOP`，OS 级光标命令）

| 动作名 | 说明 | 参数 |
|---|---|---|
| `click` / `double_click` / `triple_click` / `middle_click` / `right_click` | 各按键单击/多击 | `x`, `y`, `intent` |
| `mouse_down` / `mouse_up` | 按住 / 松开 | `x`, `y`, `intent` |
| `move` | 移动光标 | `x`, `y`, `intent` |
| `type` | 输入文本 | `text`, `press_enter`(可选, 默认 false), `intent` |
| `drag_and_drop` | 拖拽 | `start_x`, `start_y`, `end_x`, `end_y`, `intent` |
| `wait` | 暂停 | `seconds`(可选, 默认 1), `intent` |
| `press_key` / `key_down` / `key_up` | 按键/按住/释放 | `key`, `intent` |
| `hotkey` | 组合键 | `keys`: List[str], `intent` |
| `take_screenshot` | 截图 | `intent` |
| `scroll` | 方向滚动 | `x`, `y`, `direction`, `magnitude_in_pixels`(可选, 默认 300), `intent` |

### 3.2 Legacy（2.5 CU 预览 / `gemini-3-flash-preview` / `gemini-3.1-pro-preview`）动作名【官方参考实现】

来源：官方参考实现 `agent.py` 中 `LEGACY_PREDEFINED_COMPUTER_USE_FUNCTIONS` 与 `PREDEFINED_COMPUTER_USE_FUNCTIONS` 两段清单，`https://raw.githubusercontent.com/google-gemini/computer-use-preview/main/agent.py`。

| Legacy 动作名 | 新一代对应 | 备注 |
|---|---|---|
| `open_web_browser` | （browser 环境默认） | 打开浏览器 |
| `click_at` | `click` | 坐标 `x`, `y` |
| `hover_at` | `move` | 坐标 `x`, `y` |
| `type_text_at` | `type` | `x`, `y`, `text`, `press_enter`, `clear_before_typing` |
| `scroll_document` | （全局滚动，无坐标） | 参数 `direction` |
| `scroll_at` | `scroll` | 坐标 + `direction` + `magnitude` |
| `wait_5_seconds` | `wait`（固定 5s） | — |
| `go_back` | `go_back` | — |
| `go_forward` | `go_forward` | — |
| `search` | （浏览器内搜索） | — |
| `navigate` | `navigate` | `url` |
| `key_combination` | `hotkey` | `keys`（legacy 用 `"+"` 分隔字符串，执行端 split） |
| `drag_and_drop` | `drag_and_drop` | **参考实现字段为 `x`, `y`, `destination_x`, `destination_y`**；官方 Interactions API 文档表为 `start_x/start_y/end_x/end_y`，两端都需在执行端做兼容映射 |

> 备注：2.5 评测报告（AndroidWorld 适配）还出现过自定义函数 `open_app`、`long_press_at`、`go_home`，以及被排除的 `open_web_browser` / `search` / `navigate` / `hover_at` / `scroll_document` / `go_forward` / `key_combination` / `drag_and_drop`，来源：`https://storage.googleapis.com/deepmind-media/gemini/computer_use_eval_additional_info.pdf`。

### 3.3 请求/响应结构要点【官方】

- **请求（首轮）**：用户任务文本 + 当前屏幕截图（base64 PNG）+ 工具配置 `computer_use`（`environment`、可选 `excluded_predefined_functions`、`disabled_safety_policies`、`enable_prompt_injection_detection`）。
- **响应**：`steps[]`，每步类型为 `function_call` 或 `model_output`；`function_call` 含 `name`、`id`、`arguments`（坐标/文本/`intent`/可能的 `safety_decision`）。
- **回传（function_result）**：每个被执行的动作回一条结果，文本部分为 JSON（含当前 `url` 与动作结果），图像部分为新一轮截图；多动作并行时每条调用都要对应一条 `function_result`。
- 对话历史需自行追加模型回合与函数结果；参考实现只保留最近 3 轮截图（`MAX_RECENT_TURN_WITH_SCREENSHOTS = 3`），更早回合的截图图像部分被剔除。

---

## 4. 坐标空间：0–1000 归一化规范与换算

### 4.1 官方规范结论【官方】

- 模型输出坐标取值域为 **0–1000 归一化**（动作表标注 0–999），与截图实际像素解耦；**发起请求时不需要传显示尺寸**（文档原文：“there is no need to specify the display size when issuing a request”）。
- 官方四段语言（Python / JS / Java / Go）换算函数与参考实现 `agent.py` 完全一致：

```text
denormalize_x(x, screen_width)  = floor(x / 1000 * screen_width)
denormalize_y(y, screen_height) = floor(y / 1000 * screen_height)
```

参考实现原文：

```python
def denormalize_x(self, x: int) -> int:
    return int(x / 1000 * self._browser_computer.screen_size()[0])
def denormalize_y(self, y: int) -> int:
    return int(y / 1000 * self._browser_computer.screen_size()[1])
```

- 官方坐标换算示例（文档示例，视口 1440×900）：模型返回 `x=450, y=120`
  - `px = int(450 / 1000 * 1440) = 648`
  - `py = int(120 / 1000 * 900) = 108`
- 文档“Model response”示例：`{"name":"click","arguments":{"x":450,"y":120,"intent":"..."}}`；安全决策示例：`x=60, y=100`。
- 措辞辨析：文档“How to implement”一节有一句 “the model predicts pixel coordinates scaled to the height and width of the screen”，但动作表区间、示例代码、参考实现均为归一化；**落地按 0–1000 归一化实现**。

### 4.2 截图 + DOM/URL 融合方式【官方】

- **截图**：每轮动作执行后重新截屏，PNG base64 随 `function_result` 回传；输入=任务文本 + 截图 + 近期动作历史。
- **URL/结果文本**：`function_result.result` 的文本部分是 JSON，形如 `{"url": current_url, ...result}`；URL 作为文本通道喂给模型，**不是 DOM 树**。
- **DOM / 无障碍树**：默认不提供。评测报告明确 AndroidWorld/实验均为 “screenshot-only setting; no accessibility tree was provided to the models”。若需要元素级锚点，需执行端自行注入（如 Set-of-Marks 标注、ARIA 树兜底），不属于 API 默认行为。
- 【第三方】Google 开发者论坛讨论提到：卡点时可借助应用的 accessibility tree (ARIA) 给模型补上下文；这是社区工程做法，非官方默认链路：`https://discuss.google.dev/t/building-computer-use-agents/346968/3`。

---

## 5. safety_decision：官方确认策略与减少往返的工程做法

### 5.1 官方确认策略【官方】

**两层机制：**
1. **模型内后训练**：模型被训练识别高风险动作（付款、下载文件、代为发送通信等），并按开发者系统指令在高风险动作前请求确认。
2. **推理期外挂安全服务（per-step safety service）**：模型提出的每个动作在执行前由模型外的安全服务评估：(a) 阻断违反 Google 政策的高风险动作；(b) 对高风险动作要求用户确认；(c) 拦截已知非法/危险站点。

**响应字段结构（官方文档示例）：**

```json
{
  "steps": [{
    "type": "function_call",
    "name": "click",
    "arguments": {
      "x": 60, "y": 100,
      "safety_decision": {
        "explanation": "Must check check-box",
        "decision": "require_confirmation"
      }
    }
  }]
}
```

- `decision` 三态：**可执行（regular / allowed）**、**`require_confirmation`**（需用户批准）、**blocked**（阻断，执行端应停止/中断）。
- 处理流程：
  1. 若 `require_confirmation`：执行端向用户展示 `explanation` 并请求批准；
  2. 用户确认 → 在动作结果（`function_result`）中写入 `safety_acknowledgement`（官方文档示例布尔 `True`；参考实现以字符串 `"true"` 放入 `FunctionResponse.response`）；
  3. 用户终止 → 中断 Agent 循环，不再回传确认；
  4. `blocked` → 停止执行。
- 参考实现确认逻辑（`agent.py` `_get_safety_confirmation`）：仅当 `decision == "require_confirmation"` 时弹交互；`CONTINUE` 则附加 `safety_acknowledgement="true"`，`TERMINATE` 结束循环。

**内置安全政策类别（Gemini 4 / 3.x）【官方】：**

| 政策类别 | 覆盖范围 |
|---|---|
| `FINANCIAL_TRANSACTIONS` | 支付、零售结账、受管制商品相关动作，阻断或触发确认 |
| `SENSITIVE_DATA_MODIFICATION` | 健康/财务/政府记录的未授权修改 |
| `COMMUNICATION_TOOL` | 限制自主发送邮件、聊天消息、草稿 |
| `ACCOUNT_CREATION` | 限制自主在网站注册新账号 |
| `DATA_MODIFICATION` | 整体文件系统修改、数据分享、存储删除 |
| `USER_CONSENT_MANAGEMENT` | Cookie 同意横幅、隐私提示需用户接管 |
| `LEGAL_TERMS_AND_AGREEMENTS` | 阻止自主接受服务条款或具法律约束力的合同 |

**可配置项（请求侧）：**
- `disabled_safety_policies`：可覆盖部分政策（如 `["data_modification"]`）。**注意官方明确：override 只表达偏好，模型/安全服务仍可能返回 `require_confirmation`；执行端无论是否配置 override 都必须实现 safety decision 处理。**
- `excluded_predefined_functions`：排除指定内置动作（可换成自定义函数，如 HITL 场景注册 `yield_to_user`）。
- `enable_prompt_injection_detection`：可选开启截图扫描，检测隐藏对抗指令（如“Ignore previous commands”），检测到即阻断；默认 `false`。
- 系统指令（`system_instruction`）：开发者可自定义边界，官方给出的范例把动作分两类——`USER_CONFIRMATION`（协议同意、CAPTCHA、财务交易、发送通信、敏感信息、用户数据管理、浏览器数据、登录/身份冒用、无法解决的卡点）与默认 `ACTUATE`（非高风险动作主动推进）。

### 5.2 确认对速度的影响【官方 + 工程分析】

- **直接影响**：`require_confirmation` 在该步插入一次人机阻塞往返——动作暂停等待用户批准，批准后还要重新截一张最新屏幕再继续（官方范例提示：“After the user has confirmed, remember to get the user's latest screen before continuing”）。确认动作越多，端到端步数与墙钟时间越高。
- **官方政策边界**：适用条款禁止开发者绕过要求的人工确认；安全服务可独立阻断。
- **减少确认往返的工程做法（区分官方机制与社区实践）：**
  - 【官方】系统指令采用“先自动完成准备步骤、不可逆最终一步才停下确认”：填表、起草、填金额都自动做，只在点“Send / Submit / Confirm Purchase / Share”前停顿；这把确认压缩到每段工作流一次。
  - 【官方】用 `excluded_predefined_functions` + 自定义 `yield_to_user` 工具，把“不确定/不安全时交回用户”做成显式函数，而不是依赖模型随机停住。
  - 【官方】对明确低风险、隔离环境内的任务，可经评估后用 `disabled_safety_policies` 收窄政策；但必须保留 `require_confirmation` 处理链路。
  - 【官方】开启提示注入检测属安全加固，不减少确认；沙箱 VM / 容器、输入消毒、网站白/黑名单、可观测日志等为官方安全最佳实践。
  - 【第三方/社区】上下文压缩以降本提速：滚动保留最近 3 张截图，最新一张全彩、前两张降为灰度以削减视觉 token 成本；长历史做摘要压缩，保留初始任务指令与最近几步细节。来源：`https://discuss.google.dev/t/building-computer-use-agents/346968/3`（社区讨论，非官方规范）。
  - 【官方】思考等级（thinking levels）可在动作质量与执行速度间权衡；标准自动化任务可用较低思考等级。

---

## 6. 基准成绩、延迟与点击精度

### 6.1 官方基准表（Gemini 2.5 Computer Use 10-2025）【官方：模型卡 / 博客 / 评测报告】

| Benchmark | Source / Harness | Gemini 2.5 CU 10-2025 | Claude Sonnet 4.5 | Claude Sonnet 4 | OpenAI Computer-Using Agent |
|---|---|---|---|---|---|
| Online-Mind2Web | 官方榜（Official leaderboard） | **69.0%** | — | — | 61.3%（Operator） |
| Online-Mind2Web | Browserbase harness | **65.7%** | 55.0% | 61.0% | 44.3% |
| WebVoyager | 自报（self-reported，559 条日期修订后任务） | **88.9%** | — | — | 87.0% |
| WebVoyager | Browserbase harness | **79.9%** | 71.4% | 69.4% | 61.0% |
| AndroidWorld | Google DeepMind 自测（Pixel 6 / Android 13，截图-only） | **69.7%** | 56.0% | 62.1% | 无法测量（无模型访问） |
| OSWorld | 自报 | **OS 级控制尚不支持** | 61.4% | 42.2% | 38.1% |
| ScreenSpot-Pro | — | **官方材料未报告该项成绩，无官方数字** | — | — | — |

- 评测口径：pass@1 自回归采样；Online-Mind2Web 三人独立人工评判多数表决并由榜单方复核；WebVoyager 自报集为日期修订后的 559 条；Browserbase 同平台同 prompt 集同日对照。采样参数默认：temperature=1、include_thoughts=True。
- 来源：
  - 官方博客：`https://blog.google/innovation-and-ai/models-and-research/google-deepmind/gemini-computer-use-model/`
  - 模型卡：`https://storage.googleapis.com/deepmind-media/Model-Cards/Gemini-2-5-Computer-Use-Model-Card.pdf`
  - 评测补充信息：`https://storage.googleapis.com/deepmind-media/gemini/computer_use_eval_additional_info.pdf`
- ScreenSpot-Pro 说明：该基准为高分辨率专业 GUI 定位（grounding）评测，论文 `https://arxiv.org/html/2504.07981`；Google 三份官方材料（博客、模型卡、评测报告）均未列入 Gemini CU 的 ScreenSpot-Pro 成绩，本报告不引用第三方榜单凑数。

### 6.2 延迟表现【官方博客 + 图读近似】

- 官方口径：Browserbase Online-Mind2Web harness 上，Gemini 2.5 CU 在领先精度的同时提供**同档最低延迟**。
- 官方“Latency vs Quality”散点图（纵轴：每次运行平均 LLM 推理秒数，越低越好；横轴：精度，越高越好）图读近似值：Gemini 2.5 CU 约 **220 秒/次**（精度约 71%）；OpenAI CUA ~325s；Claude Sonnet 4.5 ~280s；Claude Sonnet 4 ~290s。**图读数值为人工读图近似，非官方公布的精确秒数**；官方未在正文给出逐项秒数。
- 早期用户证言（博客引用）：Poke.com 称其工作流中 Gemini CU “often being 50% faster”；Autotab 称最难评测集上表现提升最高 18%。属客户证言，非基准数据。

### 6.3 如何提升点击精度（官方建议 + 工程做法）

**官方明确建议（安全最佳实践 / 参考实现）：**
- 保持 GUI 环境一致：意外弹窗、通知、布局变化会干扰模型；每个任务尽量从干净已知状态开始。
- 截图与视口稳定：以固定视口尺寸截屏（示例 1440×900），坐标按该视口归一化换算；避免截屏区域/缩放每轮漂移。
- 参考实现提供 `--highlight_mouse`：在截图中高亮光标位置，便于视觉调试（非生产精度手段）。
- 思考等级按需调整；标准自动化任务用较低思考等级换取速度，复杂定位任务用较高等级。
- 动作执行后重新截屏再回传，让模型基于最新界面校准下一步。

**工程侧可照搬的精度措施（执行端实现，非 API 内置）：**
- 坐标换算严格按第 4.1 节公式，先截图像素、再映射物理屏幕，clamp 到图像/屏幕边界；高 DPI 下先确认截屏位图与逻辑/物理像素的对应关系（见第 7 节公式）。
- 点击前可先 `move`（悬停）再 `click`，复用模型对 hover 态的判断；拖拽用 `mouse_down` → 分段 `move` → `mouse_up`，避免一次性 `drag_and_drop` 落点偏差。
- 对小控件/密集列表：执行端可注入元素标注（SoM 序号/框）或结合 ARIA 树做二次锚点，把视觉定位转成元素选择；卡点时再回退坐标点击。
- 动作后校验：比较前后截图/目标元素状态，未命中则允许有限次重试；记录每步坐标、intent、safety 结果与最终执行动作供审计。
- 清理干扰层：关闭无关通知/弹窗，截屏前保证目标控件处于可见区域（必要时先 `scroll` 到可见）。

---

## 7. 面向 C# WinUI + Node/Rust Windows 执行器：可直接照搬的参数与算法

> 适用背景：Windows 11，执行端 C# WinUI / Win32 为宿主，Node/Rust 作为本地服务或原生助手。下表把 Gemini 的归一化动作与坐标映射到 Windows 物理屏幕。所有公式与字段均来自第 3–5 节官方口径；工程映射部分为实现建议。

### 7.1 坐标三级换算公式（0–1000 → 截图像素 → 物理屏幕）

记：
- 模型返回归一化坐标 `nx, ny ∈ [0,1000]`（官方表 0–999）。
- 发送给模型的截屏位图宽 `imgW`、高 `imgH`（位图自身像素）。
- 目标显示器在 Windows **虚拟屏坐标系**中的原点 `(monX, monY)`、物理像素宽高 `monW × monH`；该显示器 DPI 缩放比例 `d`（物理像素 = 逻辑像素 × `d`，可用 `GetDpiForMonitor` / `GetSystemMetricsForDpi` 获取）。
- 截屏位图相对该显示器的覆盖矩形若有偏移 `(ox, oy)`（位图并非整屏时）。

**第一步：归一化 → 截图像素**

```text
px = clamp(round(nx / 1000 * imgW), 0, imgW - 1)
py = clamp(round(ny / 1000 * imgH), 0, imgH - 1)
```

**第二步：截图像素 → 物理虚拟屏坐标**

情况 A：位图与显示器物理像素 1:1（DPI 感知进程、按物理像素截屏）：

```text
physX = monX + ox + px
physY = monY + oy + py
```

情况 B：位图按逻辑（DPI 未缩放）尺寸截取，位图与物理屏存在缩放 `s`（`s = monW / imgW`，纵向同理）：

```text
scaleX = monW / imgW
scaleY = monH / imgH
physX  = monX + ox + round(px * scaleX)
physY  = monY + oy + round(py * scaleY)
```

情况 C：先回逻辑坐标再乘 DPI：

```text
logicalX = monX + nx / 1000 * W_logical
logicalY = monY + ny / 1000 * H_logical
physX = round(logicalX * dX)
physY = round(logicalY * dY)
```

- 多显示器：`physX/physY` 必须落在目标显示器边界内；跨屏拖拽按起点/终点所在显示器分别换算。
- Windows 落点 API：`SetCursorPos(physX, physY)`（虚拟屏物理像素）+ `mouse_event` / `SendInput` 按下抬起；WinUI 控件 `TransformToVisual` 得到的元素边界在 DPI 感知进程下为物理像素，可与 `physX/physY` 直接比较。
- 注意：执行进程必须声明正确的 DPI 感知（Per-Monitor V2），否则 `GetSystemMetrics` 与光标坐标会按逻辑像素返回，造成高 DPI 落点偏移。

### 7.2 动作 → Windows 执行器映射表

| Gemini 动作 | 参数（归一化/文本） | Windows 执行端做法 |
|---|---|---|
| `click` | x, y, intent | 换算 `physX/physY` → 移光标 → 左键 down/up |
| `double_click` | x, y | 同点两次左键 down/up |
| `triple_click` | x, y | 同点三次 |
| `right_click` | x, y | 右键 down/up |
| `middle_click` | x, y | 中键 down/up |
| `move` | x, y | 仅移动光标（悬停），不按键 |
| `mouse_down` | x, y | 左键按住不松 |
| `mouse_up` | x, y | 松开左键 |
| `type` | text, press_enter, intent | 聚焦当前控件后逐字输入；`press_enter=true` 追加回车；官方范例输入前先 `Meta+A` 全选再退格清空 |
| `drag_and_drop` | start_x, start_y, end_x, end_y（文档名）；参考实现字段 x,y,destination_x,destination_y | 起点按下 → 分段移动到终点 → 抬起；两端字段名做兼容 |
| `scroll` | x, y, direction, magnitude_in_pixels | 在 `physX/physY` 处滚轮；`magnitude` 同样按 1000 归一化到滚动像素（参考实现：上下方向按 Y 轴归一化、左右按 X 轴归一化）；默认 300 |
| `press_key` | key, intent | 单键按下并释放 |
| `key_down` | key | 按住 |
| `key_up` | key | 释放 |
| `hotkey` | keys: List[str] | 组合键同时按下再依次释放（legacy `key_combination` 为 `"+"` 分隔字符串，先 split） |
| `wait` | seconds（默认 1） | 睡眠对应秒数 |
| `take_screenshot` | intent | 重新截屏，作为本轮结果图像回传 |
| `navigate` / `go_back` / `go_forward` | url（仅浏览器/桌面浏览器控件） | 交宿主浏览器实例处理；纯 OS 动作环境可不实现 |
| `open_app`（mobile） / `long_press`（mobile） | app_name / x,y,seconds | 桌面端按需映射为启动应用 / 长按（默认 2s） |

### 7.3 安全决策处理伪代码（执行端必接）

```text
for step in response.steps:
    if step.type != "function_call": continue
    args = step.arguments
    sd = args.get("safety_decision")
    if sd and sd.decision == "require_confirmation":
        show_user_confirmation(sd.explanation)
        if user_denied():
            halt_loop(); return
        ack = True            # 官方文档布尔；参考实现用字符串 "true"
    elif sd and sd.decision == "blocked":
        halt_loop(); return
    else:
        ack = None
    result = execute(step.name, args)          # 内部做归一化→物理坐标换算
    send_function_result(step.name, step.id,
                         {url: current_url, result, safety_acknowledgement: ack})
```

### 7.4 上下文与回传要点（照搬参考实现）

- 每轮回传：文本 JSON（当前 URL + 动作结果）+ 新截图 PNG；每个 `function_call` 对应一条 `function_result`。
- 历史只保留最近 3 轮截图；更早回合剔除图像部分以控 token。
- 首轮请求携带：任务文本 + 初始截图 + `computer_use` 工具配置（`environment`、排除动作、安全政策、注入检测开关）。
- 环境隔离：官方建议沙箱 VM / 容器或受限浏览器配置；执行端保留提示词、截图、模型建议动作、安全响应、最终执行动作的完整日志。

---

## 8. 指定 raw SKILL.md 只读核查结果

核查 URL：`https://raw.githubusercontent.com/google-gemini/demolab/main/skills/gemini-frontend-design/SKILL.md`

| 项目 | 结果 |
|---|---|
| HTTP 可访问性 | **200，可正常抓取**（非 404，仓库路径未失效） |
| 文件元数据（GitHub Contents API） | 文件名 `SKILL.md`；路径 `skills/gemini-frontend-design/SKILL.md`；blob SHA `a9dbdc92e08e7ba7dfba3f5cc00b077bf662e357`；**大小 15,982 字节**；类型 file |
| 页面/内容主题 | Web/前端设计 Skill：面向简报设计并打磨网站/Web App，覆盖布局、配色、排版、自定义图像与动效；含视觉方向、首屏、图像与动效、UI/文案禁忌、交付前清单等章节 |
| Frontmatter | `name: gemini-frontend-design`；`license: Apache-2.0`；`metadata.author: Google Gemini`；`origin: gemini-original`；`version: "1.0.0"` |
| 最后更新线索 | 路径提交历史仅 **1 个提交**：SHA `dbb8bb45b23a2bd19c61223559b1e2ba84c18089`，作者 `genevieve-h`，时间 **2026-11-10T11:38:06Z**，提交信息 “feat: add gemini-frontend-design skill and plugin manifests”。即该文件自引入后**截至核查无后续更新提交**；frontmatter 版本仍为 1.0.0，页面内无其他 commit/版本说明 |
| 核查动作 | 仅 `web_fetch` 抓取 raw 内容与 GitHub API 元数据/提交历史；**未安装该 skill、未修改任何本地文件** |

证据 URL：
- raw 文件：`https://raw.githubusercontent.com/google-gemini/demolab/main/skills/gemini-frontend-design/SKILL.md`
- Contents API（大小/SHA）：`https://api.github.com/repos/google-gemini/demolab/contents/skills/gemini-frontend-design/SKILL.md`
- 提交历史 API：`https://api.github.com/repos/google-gemini/demolab/commits?path=skills/gemini-frontend-design/SKILL.md`
- 提交页：`https://github.com/google-gemini/demolab/commit/dbb8bb45b23a2bd19c61223559b1e2ba84c18089`
- 仓库浏览页：`https://github.com/google-gemini/demolab/blob/main/skills/gemini-frontend-design/SKILL.md`

> 说明：该 Skill 是前端设计指导，与 computer use 动作空间无直接关系；本次按任务要求仅核查可访问性与更新线索。

---

## 9. 真实 URL 清单（均可直接打开）

**官方一手**
- Computer Use API 文档：`https://ai.google.dev/gemini-api/docs/computer-use`
- Gemini 2.5 Computer Use 发布博客：`https://blog.google/innovation-and-ai/models-and-research/google-deepmind/gemini-computer-use-model/`
- Gemini 2.5 Computer Use 模型卡（PDF）：`https://storage.googleapis.com/deepmind-media/Model-Cards/Gemini-2-5-Computer-Use-Model-Card.pdf`
- 评测补充信息（PDF）：`https://storage.googleapis.com/deepmind-media/gemini/computer_use_eval_additional_info.pdf`
- 官方参考实现仓库：`https://github.com/google-gemini/computer-use-preview`
- 参考实现 `agent.py`（动作清单/归一化/安全确认）：`https://raw.githubusercontent.com/google-gemini/computer-use-preview/main/agent.py`
- Project Mariner 官方页：`https://deepmind.google/models/project-mariner/`
- Google I/O 2025 官方博客（Mariner 多 Agent / 能力入 API）：`https://blog.google/innovation-and-ai/models-and-research/google-deepmind/gemini-universal-ai-assistant/`
- Vertex AI Computer Use 文档：`https://cloud.google.com/vertex-ai/generative-ai/docs/computer-use`
- 官方参考实现（文档链接短链）：`https://github.com/google/computer-use-preview`

**核查目标（demolab SKILL.md）**
- raw：`https://raw.githubusercontent.com/google-gemini/demolab/main/skills/gemini-frontend-design/SKILL.md`
- Contents API：`https://api.github.com/repos/google-gemini/demolab/contents/skills/gemini-frontend-design/SKILL.md`
- 提交历史：`https://api.github.com/repos/google-gemini/demolab/commits?path=skills/gemini-frontend-design/SKILL.md`
- 提交页：`https://github.com/google-gemini/demolab/commit/dbb8bb45b23a2bd19c61223559b1e2ba84c18089`

**第三方旁证（已标注口径，非 Google 官方）**
- ScreenSpot-Pro 论文：`https://arxiv.org/html/2504.07981`
- 模型线/下线时间线对照：`https://ecorpit.com/gemini-vs-claude-vs-openai-computer-use-browser-agent-2026/`
- Mariner 停止服务报道（GIGAZINE 转 The Verge）：`https://www.gigazine.net/gsc_news/en/20260507-google-shuts-down-project-mariner`
- Mariner 时间线旁证（Lumina）：`https://lumina-seo.com/blog/google-agent-ai-crawler/`
- Google 开发者论坛（截图滚动窗口/灰度/历史压缩等社区做法）：`https://discuss.google.dev/t/building-computer-use-agents/346968/3`

---

## 10. 未决与局限

1. **ScreenSpot-Pro 无官方数字**：Google 官方三份材料均未报告 Gemini CU 的定位基准成绩；如需该数据只能引用第三方评测，需另行核实样本与口径。
2. **延迟秒数为图读近似**：官方只给散点图与“最低延迟”结论，未公布逐项精确秒数；本报告 220/280/290/325 秒为读图估计，引用时需注明。
3. **桌面 OS 级控制成熟度**：2.5 预览版明确未优化 OS 级控制（OSWorld 不支持）；当前 3.x/4 虽提供 `ENVIRONMENT_DESKTOP`，但官方公开的桌面基准成绩仍有限，落地 Windows 桌面场景需自行验证精度。
4. **拖拽字段名两代不一致**：官方 Interactions API 表为 `start_x/start_y/end_x/end_y`，参考实现为 `x/y/destination_x/destination_y`；执行端需同时兼容。
5. **安全政策 override 不保证豁免**：`disabled_safety_policies` 只是偏好，安全服务仍可返回 `require_confirmation`，执行端不可移除确认链路。
