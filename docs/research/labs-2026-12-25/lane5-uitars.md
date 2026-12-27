# Lane 5 调研：UI-TARS / UI-TARS-desktop、豆包 computer-use、Qwen2.5-VL·Qwen3-VL grounding、SeeClick、OS-Atlas、CogAgent

> 调研性质：严格只读。仅通过 `general_search` / `web_fetch` 核查公开网络资料；本地代码只做 Read/Grep，未修改 `codeSkydive-main` 下任何文件；未下载模型权重、未调用扣费 API、未跑 live 测试。
> 调研时间：2026-12-25。所有结论均附来源 URL；公开实测数字与工程目标/假设在文中分别标注，不混为一谈。

---

## 0. 结论速览

- **UI-TARS 是字节跳动的原生 GUI agent 模型家族**（端到端感知→推理→ grounding→动作），开源桌面栈 **UI-TARS-desktop** 提供 Electron 应用 + `@ui-tars/sdk` 多平台 Operator 抽象；仓库现已归档（read-only）。
- **坐标约定必须按模型版本区分，不能混用**：UI-TARS-1.0（Qwen2-VL 基座）/ Qwen2-VL 系用 **0–1000 归一化相对坐标**；UI-TARS-1.5（Qwen2.5-VL 基座）/ Qwen2.5-VL 系用 **smart_resize 后图空间的绝对像素坐标**；Qwen3-VL 回到 **0–1000（0–999）归一化相对坐标**。反算公式见 §3。
- **ScreenSpot-Pro 是高分辨率专业软件整屏 grounding 基准**；论文与官方 leaderboard **只公布准确率，未公开推理延迟（秒/毫秒）**。当前 leaderboard 上 UI-TARS-1.5 准确率 61.6%（开源头部之一）；开源小模型 grounding 的单步延迟可参考 UI-Vision 基准的 H100 实测（OS-Atlas-7B 约 0.76–0.95 s/query，UGround-7B 约 0.60 s）。
- **分层架构（大模型规划 + 小模型/UIA·DOM 快定位）有公开依据**：OS-Atlas 的 Planner→Grounding→Action 三模式、ScreenSeekeR 的「强 planner 预测候选区域→级联裁剪→小 grounding 模型在窄区定位」、UI-TARS-desktop SDK 的「规划模型产出步骤清单、执行模型逐步跑」。落地到本仓库的 Node（服务/编排）+ Rust（native-win 输入/截图/UIA）+ C#（app-win 命令栏/可视化反馈）映射见 §7。

---

## 1. 模型与项目谱系总览

| 项目 / 模型 | 机构 | 基座 / 参数 | 定位 | 坐标约定 | 来源 |
|---|---|---|---|---|---|
| UI-TARS（1.0，2B/7B/72B-SFT/DPO） | 字节跳动 | Qwen2-VL | 原生 GUI agent 模型，System-2 推理 | 0–1000 归一化（factor 1000） | https://github.com/bytedance/UI-TARS ；https://arxiv.org/abs/2501.12326 |
| UI-TARS-1.5（含开源 1.5-7B） | 字节跳动 | Qwen2.5-VL | GUI 任务 + 游戏 + grounding | smart_resize 图空间绝对像素 | https://github.com/bytedance/UI-TARS ；https://arxiv.org/abs/2501.12326 |
| UI-TARS-2 | 字节跳动 | 多轮 RL 的全能力 agent 模型 | 桌面/手机/游戏/代码/工具调用 | 沿用 1.5 系输出格式 | https://arxiv.org/abs/2509.02544 |
| Seed-1.5-VL / Seed-1.6 系列、Doubao 1.5-15B/20B（豆包视觉） | 字节跳动 | 闭源/内部视觉模型 | UI-TARS-desktop 支持的 OpenAI 兼容后端；CLI 示例 `doubao-1-5-thinking-vision-pro-250428` | 按对应基座版本，SDK 内 `UITarsModelVersion` 枚举区分 | https://github.com/bytedance/UI-TARS-desktop ；https://github.com/bytedance/UI-TARS-desktop/blob/main/packages/ui-tars/shared/src/constants/vlm.ts |
| Qwen2.5-VL（3B/7B/32B/72B） | 阿里云 | 自研动态分辨率 ViT + Window Attention | 通用 VLM，支持检测框/点定位 | smart_resize 图空间**绝对像素** | https://arxiv.org/abs/2502.13923 ；https://help.aliyun.com/zh/model-studio/vision |
| Qwen3-VL | 阿里云 | 新一代 VLM | 通用 VLM，2D/3D 定位 | **0–1000（0–999）归一化相对坐标** | https://help.aliyun.com/zh/model-studio/vision ；https://dev.to/yusuke_post/object-detection-with-an-edge-vlm-finding-objects-by-words-with-qwen3-vl-4b-5dki |
| SeeClick | 南京大学等 | 9.6B，GUI grounding 预训练 | 纯截图视觉 GUI agent；首个真实 GUI grounding 基准 ScreenSpot 作者 | 点/框坐标（输出 `<point>` 风格） | https://arxiv.org/abs/2401.10935 ；https://github.com/njucckevin/SeeClick |
| OS-Atlas（4B/7B） | 上海 AI Lab / SJTU / HKU / MIT | 基座 VLM + 13M 元素 grounding 语料预训练 | 基础动作模型，Planner/Grounding/Action 三模式 | 检测框/点坐标 | https://arxiv.org/abs/2410.23218 ；https://osatlas.github.io/ ；https://github.com/OS-Copilot/OS-Atlas |
| CogAgent（9B/18B） | 清华 THUDM | 18B 双分辨率编码器，输入 1120×1120 | GUI 理解/导航，CVPR 2024 Highlight | 检测框/点坐标 | https://arxiv.org/abs/2312.08914 ；https://github.com/THUDM/CogAgent |

补充：
- **豆包 computer-use**：面向消费者的闭源产品，对应能力在字节内部由 Seed/豆包视觉系列承载；开源侧 UI-TARS-desktop 只通过 OpenAI 兼容协议接这些模型，不绑定 Codex/ChatGPT 登录。SDK 常量枚举 `DOUBAO_1_5_15B`、`DOUBAO_1_5_20B`（来源：https://github.com/bytedance/UI-TARS-desktop/blob/main/packages/ui-tars/shared/src/constants/vlm.ts ）。
- UI-TARS-1.0 论文：OSWorld 24.6（50 步）/22.7（15 步），AndroidWorld 46.6（https://arxiv.org/abs/2501.12326 ）。UI-TARS-2：Online-Mind2Web 88.2、OSWorld 47.5、WindowsAgentArena 50.6、AndroidWorld 73.3（https://arxiv.org/abs/2509.02544 ）。

---

## 2. UI-TARS-desktop 开源架构与动作空间

### 2.1 仓库演进：两个产物，同一 monorepo

仓库 https://github.com/bytedance/UI-TARS-desktop （Apache-2.0，归档于 2026-11-09，read-only）在 README 中明确分两个项目：

1. **Agent TARS**：通用多模态 agent 栈，主打 CLI + Web UI，内核基于 MCP，可挂载外部 MCP Server；浏览器侧支持 GUI Agent / DOM / 混合策略；支持 headful 与 headless server 模式。
2. **UI-TARS Desktop**：基于 UI-TARS 模型的原生桌面 GUI agent 应用，提供本地/远程 computer operator 与 browser operator。

来源：https://github.com/bytedance/UI-TARS-desktop ；https://github.com/bytedance/UI-TARS-desktop/blob/main/docs/sdk.md

### 2.2 目录 / 包结构（具体 URL）

**应用层（Electron，main/preload/renderer）**
- `apps/ui-tars/`：https://github.com/bytedance/UI-TARS-desktop/tree/main/apps/ui-tars
  - `src/main/agent/`：主进程 agent 编排
  - `src/main/ipcRoutes/`、`remote/`、`services/`、`store/`、`window/`、`tray.ts`、`menu.ts`
  - `src/preload/`、`src/renderer/`

**agent-infra 基础设施（MCP / 浏览器 / 工具）**
- `packages/agent-infra/`：https://github.com/bytedance/UI-TARS-desktop/tree/main/packages/agent-infra
  - `browser/`、`browser-use/`：浏览器操作与视觉/DOM 策略
  - `mcp-client/`、`mcp-http-server/`、`mcp-servers/`、`mcp-shared/`、`mcp-benchmark/`：MCP 客户端、HTTP MCP server、内置 MCP 服务、共享协议
  - `create-new-mcp/`、`search/`、`shared/`、`logger/`

**ui-tars 核心包**
- `packages/ui-tars/`：https://github.com/bytedance/UI-TARS-desktop/tree/main/packages/ui-tars
  - `action-parser/`：动作字符串解析（坐标换算、Thought/Reflection 抽取）
  - `sdk/`：`GUIAgent` / `UITarsModel` / `Operator` 抽象
  - `operators/`：执行器（见 §2.3）
  - `electron-ipc/`、`cli/`、`shared/`、`utio/`、`visualizer/`
  - `visualizer/`：fork 自 `@midscene/visualizer`，HTML 叠加层做动作点/框视觉反馈（https://github.com/bytedance/UI-TARS-desktop/tree/main/packages/ui-tars/visualizer ）

### 2.3 Operator：nut.js / 原生输入 / 截图 / 浏览器 / 移动端

Operator 目录：https://github.com/bytedance/UI-TARS-desktop/tree/main/packages/ui-tars/operators

| 执行器 | 目录 | 实现要点 | 来源 |
|---|---|---|---|
| nut-js（桌面本地） | `operators/nut-js/` | 依赖 `@computer-use/nut-js` ^4.2.0（nut.js 跨平台桌面自动化封装）、`jimp`（图像）、`big.js`；鼠标点击/双击/右键/拖拽/悬停、键盘输入/热键、滚动、截图 | https://github.com/bytedance/UI-TARS-desktop/tree/main/packages/ui-tars/operators/nut-js ；https://raw.githubusercontent.com/bytedance/UI-TARS-desktop/main/packages/ui-tars/operators/nut-js/package.json |
| Browser operator | `operators/browser-operator/` | 浏览器内操作（视觉/DOM 混合） | https://github.com/bytedance/UI-TARS-desktop/tree/main/packages/ui-tars/operators/browser-operator |
| Browserbase | `operators/browserbase/` | 远程浏览器云 | 同上 |
| 移动端（ADB） | `operators/adb/` | 手机/模拟器操作 | 同上 |

SDK Operator 接口（`@ui-tars/sdk`）只要求两个方法：
- `screenshot()` → `ScreenshotOutput { base64, scaleFactor /* DPR */ }`
- `execute(params: ExecuteParams)` → 执行解析后的预测；`ExecuteParams` 含 `prediction`、`parsedPrediction`、`screenWidth`、`screenHeight`、`scaleFactor`、`factors`（坐标缩放因子）。

来源：https://github.com/bytedance/UI-TARS-desktop/blob/main/docs/sdk.md （SDK 类图 `GUIAgent<T extends Operator> / UITarsModel / Operator / NutJSOperator / WebOperator / MobileOperator`）。

**执行循环（SDK 文档时序图）**：
1. 循环内 `operator.screenshot()` 取当前截图 + 物理屏幕尺寸；
2. `model.invoke(instruction + actionSpaces + screenshots.slice(-5))`（**默认只带最近 5 张截图**）；
3. 模型返回 `prediction`（如 `click(start_box='(27,496)')`）；
4. `operator.execute(prediction)` 执行；状态 `INIT → RUNNING → END / MAX_LOOP`，`maxLoopCount` SDK 文档默认 25，常量 `MAX_LOOP_COUNT = 100`。

来源：https://github.com/bytedance/UI-TARS-desktop/blob/main/docs/sdk.md ；常量 https://github.com/bytedance/UI-TARS-desktop/blob/main/packages/ui-tars/shared/src/constants/vlm.ts

**规划模型与执行模型分离**：SDK 文档明确给出可落地模式——先用 reasoning/planning 模型产出步骤清单（`open chrome`、`open trip.com`、`click "search" button`…），再对每个步骤 `guiAgent.run(plan)` 逐步执行。来源：https://github.com/bytedance/UI-TARS-desktop/blob/main/docs/sdk.md （"Planning" 一节）。

### 2.4 动作空间（按 prompt 模板枚举）

UI-TARS 官方 prompt 模板（`codes/ui_tars/prompt.py`）分三类：`COMPUTER_USE` / `MOBILE_USE` / `GROUNDING`。桌面端动作：

- `click(point='<point>x1 y1</point>')`
- `left_double(point=...)`
- `right_single(point=...)`
- `drag(start_point=..., end_point=...)`
- `hotkey(key='ctrl c')`（空格分隔，小写，一次不超过 3 键）
- `type(content='xxx')`（提交用结尾 `\n`）
- `scroll(point=..., direction='down/up/right/left')`
- `wait()`（停 5 s 再截图看变化）
- `finished(content='xxx')`

移动端额外：`long_press`、`open_app(app_name=...)`、`press_home()`、`press_back()`；grounding 模板只输出 `click(point=...)`。

来源：https://github.com/bytedance/UI-TARS/blob/main/codes/ui_tars/prompt.py ；动作解析器 https://github.com/bytedance/UI-TARS-desktop/blob/main/packages/ui-tars/action-parser/src/actionParser.ts

### 2.5 截图与鼠标视觉反馈

- Operator 返回 `base64 + scaleFactor(DPR)`；应用侧 `visualizer`（fork 自 Midscene 视觉化包）在 renderer 叠加 HTML 标注点/框，作为实时反馈。
- 动作点坐标在解析阶段就完成「模型坐标 → 物理像素 → DPR 缩放」换算（见 §3.3），最终 `start_coords` 可直接交给执行器。
- 远程模式：`apps/ui-tars/src/main/remote/` + `operators/browserbase/` 提供远程 computer/browser operator；MCP 侧通过 `mcp-http-server` 对外暴露。

---

## 3. 坐标系统与 smart_resize 换算公式（精确到 factor / 取整 / 反算）

### 3.1 先分清：三种坐标约定（按模型版本，不要混淆）

| 模型/基座 | 坐标约定 | 数值范围 | 反算到原图像素 | 代码证据 |
|---|---|---|---|---|
| UI-TARS-1.0（Qwen2-VL 基座）、Qwen2-VL | **归一化相对坐标**，因子 `factor=1000` | [0,1000] | `x_px = x/1000 * orig_w`，`y_px = y/1000 * orig_h` | Python `action_parser.py`：非 qwen25vl 分支 `float(num)/factor`；TS `actionParser.ts`：`V1_0` 用 `factors=[1000,1000]` |
| UI-TARS-1.5、Qwen2.5-VL | **smart_resize 后图空间的绝对像素** | 像素（≤resized_w/h） | `x_px = x_model / resized_w * orig_w`，`y_px = y_model / resized_h * orig_h` | Python `qwen25vl` 分支：`x/ smart_resize_width`、`y/ smart_resize_height`；TS `V1_5` 分支：`num / smartResizeFactors[factorIndex]` |
| Qwen3-VL、Qwen3.5/3.6 等新代 | **归一化相对坐标** | [0,999]/[0,1000] | `x_px = x/1000 * orig_w`，`y_px = y/1000 * orig_h` | 阿里云百炼文档：「Qwen2.5-VL 返回缩放后图像绝对像素；Qwen3-VL 系列返回归一化到 [0,999] 的相对坐标」 |

来源：
- Python 解析器：https://github.com/bytedance/UI-TARS/blob/main/codes/ui_tars/action_parser.py （注释："Qwen2.5vl output absolute coordinates, qwen2vl output relative coordinates"）
- TS 解析器：https://github.com/bytedance/UI-TARS-desktop/blob/main/packages/ui-tars/action-parser/src/actionParser.ts
- 坐标教程：https://github.com/bytedance/UI-TARS/blob/main/README_coordinates.md
- 阿里云文档：https://help.aliyun.com/zh/model-studio/vision
- Qwen3-VL 0–1000 佐证：https://dev.to/yusuke_post/object-detection-with-an-edge-vlm-finding-objects-by-words-with-qwen3-vl-4b-5dki

**坑位提醒**：
- UI-TARS 仓库 README 示例调用 `parse_action_to_structure_output(..., factor=1000, model_type="qwen25vl")`；在 `qwen25vl` 分支里 `factor` 参数被忽略，实际走 smart_resize 绝对像素换算，`factor=1000` 只对旧 `qwen2vl` 生效。不要被示例参数误导。
- TS 解析器中 `V1_5` 必须传入 `screenContext {width, height}` 才会计算 `smartResizeFactors`；缺省则回退到 `factors` 归一化。
- 框坐标若模型只给 2 点，解析器补成 4 点 `[x,y,x,y]`；点击取框中心：`((x1+x2)/2, (y1+y2)/2)`。

### 3.2 smart_resize 公式（Qwen2.5-VL / UI-TARS-1.5，factor=28）

源码（qwen-vl-utils）：https://raw.githubusercontent.com/QwenLM/Qwen2.5-VL/main/qwen-vl-utils/src/qwen_vl_utils/vision_process.py
UI-TARS 副本：https://github.com/bytedance/UI-TARS/blob/main/codes/ui_tars/action_parser.py ；https://github.com/bytedance/UI-TARS/blob/main/README_coordinates.md

**常量**
- `IMAGE_FACTOR = 28`（= patch_size 14 × SPATIAL_MERGE_SIZE 2）
- `MAX_RATIO = 200`（宽高比上限，超出抛错）
- qwen-vl-utils 默认：`min_pixels = IMAGE_MIN_TOKEN_NUM(4) × 28²`，`max_pixels = IMAGE_MAX_TOKEN_NUM(16384) × 28²`
- UI-TARS Python 端：`MIN_PIXELS = 100 × 28²`，`MAX_PIXELS = 16384 × 28²`
- UI-TARS-desktop TS 常量（`constants/vlm.ts`）：
  - `MIN_PIXELS = 100 × 28²`
  - `MAX_PIXELS_V1_0 = 2700 × 28²`
  - `MAX_PIXELS_V1_5 = 16384 × 28²`
  - `MAX_PIXELS_DOUBAO = 5120 × 28²`
  - `MAX_PIXELS_V1_5 = 16384 × 28²`
  - `DEFAULT_FACTOR = 1000`
  - 来源：https://github.com/bytedance/UI-TARS-desktop/blob/main/packages/ui-tars/shared/src/constants/vlm.ts

**取整辅助函数**
```
round_by_factor(n, f) = round(n / f) * f    # 最近的 f 倍数（四舍五入）
floor_by_factor(n, f) = floor(n / f) * f    # 向下取 f 倍数
ceil_by_factor(n, f)  = ceil(n / f)  * f    # 向上取 f 倍数
```

**smart_resize(height, width, factor=28, min_pixels, max_pixels)**
1. 若 `max(h,w)/min(h,w) > 200` → 抛 ValueError（宽高比超限）。
2. 先各自凑 28 倍数：
   - `h_bar = max(factor, round_by_factor(height, factor))`
   - `w_bar = max(factor, round_by_factor(width, factor))`
3. 像素超限缩小：若 `h_bar * w_bar > max_pixels`：
   - `beta = sqrt(height*width / max_pixels)`
   - `h_bar = floor_by_factor(height / beta, factor)`
   - `w_bar = floor_by_factor(width / beta, factor)`
4. 像素不足放大：若 `h_bar * w_bar < min_pixels`：
   - `beta = sqrt(min_pixels / (height*width))`
   - `h_bar = ceil_by_factor(height * beta, factor)`
   - `w_bar = ceil_by_factor(width * beta, factor)`
5. 返回 `(h_bar, w_bar)`（注意返回顺序是高、宽；TS 实现返回 `[w_bar, h_bar]`，宽高顺序不同，对接时务必核对）。

**Qwen3-VL 的 factor=32**（patch_size 16 × merge_size 2）：本仓库现有校准实现 `src/local/convention-ruler.js` 注释记录其 preprocessor：`factor 32, MIN_PIXELS 65536, MAX_PIXELS 16,777,216, ratio cap 200`，smart_resize 同构。来源：本地只读文件 `codeSkydive-main\src\local\convention-ruler.js`（第 16–41 行）。

### 3.3 模型坐标 → 原图坐标反算（含 DPR）

**Qwen2.5-VL / UI-TARS-1.5（绝对像素，smart_resize 图空间）**
```
resized_h, resized_w = smart_resize(orig_h, orig_w, factor=28, min_pixels, max_pixels)
x_ratio = x_model / resized_w
y_ratio = y_model / resized_h
x_px = round(x_ratio * orig_w)
y_px = round(y_ratio * orig_h)
# 高分屏再乘 DPR（scaleFactor），由 Operator 截图侧返回
x_physical = x_px * scaleFactor
y_physical = y_px * scaleFactor
```
官方教程示例：`new_coordinate = (int(model_output_width/new_width * width), int(model_output_height/new_height * height))`（https://github.com/bytedance/UI-TARS/blob/main/README_coordinates.md ）。

**0–1000 归一化（UI-TARS-1.0 / Qwen2-VL / Qwen3-VL）**
```
x_px = (x_model / 1000) * orig_w
y_px = (y_model / 1000) * orig_h
x_physical = x_px * scaleFactor
```

**边界坑清单**
- 宽高比 >200 直接报错，不要静默裁切；
- 缩小走 floor、放大走 ceil，不能统一用 round，否则边界像素越界；
- `min/max_pixels` 必须按模型版本取值（见 §3.2 表），混用会导致缩放尺寸错误、坐标漂移；
- 多显示器 / DPI 缩放：先取物理分辨率与 DPR，换算后再乘 `scaleFactor`；坐标系原点按截图左上角对齐；
- 图标/小目标在高分辨率整屏下相对尺寸变小，精度下降（ScreenSpot-Pro 论文核心发现，见 §4）。

---

## 4. ScreenSpot-Pro：准确率与延迟（来源、测试条件、不混用口径）

### 4.1 基准构成（测试条件）

ScreenSpot-Pro：1,581 条指令、每条对应一张独立整屏截图；覆盖 23 个应用、5 类行业（开发/创意/CAD 工程/科学分析/办公）与 3 个 OS（Windows/macOS/Linux）；**整屏高分辨率**，区别于 ScreenSpot 的局部裁剪图。来源：https://arxiv.org/abs/2504.07981 ；https://arxiv.org/html/2504.07981v1

### 4.2 论文 v1（2025-04-04）端到端模型准确率（Avg, %）

论文 Table 2（End-to-end models，无 planner 辅助；条件：整屏、专家标注、默认 prompt）：

| 模型 | Avg 准确率 | 来源 |
|---|---|---|
| QwenVL-7B | 0.1 | 论文 Table 2 |
| GPT-4o | 0.8 | 同上 |
| SeeClick (7B) | 1.1 | 同上 |
| Qwen2-VL-7B | 1.6 | 同上 |
| OS-Atlas-4B | 3.7 | 同上 |
| MiniCPM-V (7B) | 3.0 | 同上 |
| ShowUI (2B) | 7.7 | 同上 |
| CogAgent (18B) | 7.7 | 同上 |
| AriaUI (MOE, 3.9B active) | 11.3 | 同上 |
| OS-Atlas-7B | 18.9 | 同上 |
| UGround (7B) | 16.5 | 同上 |

论文摘要：当时最强端到端模型仅 18.9%；ScreenSeekeR（强 planner 引导级联裁剪，不额外训练）把 OS-Atlas-7B 从 18.9% 提到 48.1%（+254% 相对提升）。
来源：https://arxiv.org/abs/2504.07981 ；https://arxiv.org/html/2504.07981v1

### 4.3 官方 leaderboard 当前准确率（%，整屏、同一基准）

Leaderboard：https://gui-agent.github.io/grounding-leaderboard/ （页面无延迟列，仅有准确率列）。取与本赛道相关的开源/基座模型：

| 模型 | Avg 准确率 | 榜单位次 | 备注 |
|---|---|---|---|
| UI-TARS-1.5 | 61.6 | #30 | 字节开源头部；与 UI-TARS 仓库 README 数字一致 |
| Seed-1.5-VL | 60.9 | #31 | 字节 Seed 系列 |
| Qwen2.5-VL-72B-Instruct | 53.3 | #43 | 通用 VLM，非 GUI 专用 |
| Qwen2.5-VL-32B-Instruct | 48.0 | #51 | 同上 |
| UI-TARS-72B（1.0 时代） | 38.1 | #58 | 1.0 基座 |
| UI-TARS-7B（1.0 时代） | 35.7 | #62 | 同上 |
| Qwen2.5-VL-7B-Instruct | 26.8 | #68 | 通用 VLM |
| UI-TARS-2B（1.0 时代） | 27.7 | #67 | 1.0 基座 |
| OS-Atlas-7B | 18.9 | #71 | 与论文 v1 一致 |

来源：https://gui-agent.github.io/grounding-leaderboard/

### 4.4 UI-TARS 仓库 README 两个时代的 grounding 数字（注意基准名不同）

**ScreenSpot-Pro**（UI-TARS 1.5 时代 README）：

| 模型 | ScreenSpot-Pro |
|---|---|
| UI-TARS-72B-DPO（1.0） | 38.1 |
| UI-TARS-1.5-7B | 49.6 |
| UI-TARS-1.5 | 61.6 |
| OpenAI CUA | 23.4 |
| Claude 3.7 | 27.7 |
| 此前 SOTA | 43.6 |

**ScreenSpot-V2**（同表，另一基准，勿与 Pro 混算）：UI-TARS-1.5 94.2；OpenAI CUA 87.9；Claude 3.7 87.6；此前 SOTA 91.6。

**ScreenSpot（旧基准，1.0 时代 README_v1.md）**：UI-TARS-2B 82.3、7B 89.5、72B 88.4；SeeClick 53.4、CogAgent 47.4、Qwen2-VL 55.3、OS-Atlas-7B 82.5。
来源：https://github.com/bytedance/UI-TARS （主 README）；https://github.com/bytedance/UI-TARS/blob/main/README_v1.md

> 口径提示：ScreenSpot（局部裁剪）、ScreenSpot-v2、ScreenSpot-Pro（整屏高分辨率专业软件）是三个不同基准，数字不可横向比较；上表已按基准分列。

### 4.5 延迟：公开数据现状

- **ScreenSpot-Pro 论文与官方 leaderboard 均未公开推理延迟（秒/毫秒）数字**；leaderboard 只有准确率。需要延迟只能引用其他基准的实测。
- 可参考的公开实测（UI-Vision 基准，1×H100，Transformers + FlashAttention-2，单 query 平均延迟 / 输出 token / GPU 数）：

| 任务 | 模型 | 延迟 (s) | 输出 tokens | GPU | 来源 |
|---|---|---|---|---|---|
| Element Grounding | UGround-7B | 0.60 | 6.42 | 1 | https://arxiv.org/html/2503.15661v2 （Table 9） |
| Element Grounding | OSAtlas-7B | 0.76 | 40.6 | 1 | 同上 |
| Element Grounding | Aguvis-7B | 1.38 | 18.3 | 1 | 同上 |
| Element Grounding | UI-TARS-7B | 4.97 | 66.1 | 2 | 同上 |
| Element Grounding | CogAgent24-9B | 6.14 | 173.2 | 1 | 同上 |
| Element Grounding | UI-TARS-72B | 12.1 | 57.6 | 4 | 同上 |
| Layout Grounding | Qwen2VL-7B | 0.95 | 25.7 | 1 | 同上（Table 10） |
| Layout Grounding | OSAtlas-7B | 0.95 | 39.8 | 1 | 同上 |
| Layout Grounding | CogAgent24-9B | 6.71 | 192.1 | 1 | 同上 |
| Action Prediction | ShowUI-2B | 0.60 | 25.3 | 1 | 同上（Table 11） |
| Action Prediction | UI-TARS-7B | 1.70 | 58.0 | 1 | 同上 |

- 另一篇 2026 遥测研究（UI-TARS 家族，OSWorld，H100）：整体中位 **prompt 延迟 14.91 s**、**动作延迟 8.8 s**；分域 prompt 7.1–22.8 s、动作 7.1–13.4 s；动作延迟主要由环境驱动而非模型规模。来源：https://arxiv.org/pdf/2612.02758 （后续遥测口径，供参考，非 ScreenSpot-Pro 条件）。
- 结论：**小模型 grounding 单 query 在 H100 上可压到 0.6–1.0 s 量级；端到端 agent 模型（含推理文本）单步 1.7–5 s 量级；本地 CPU/NPU 上的延迟公开数据缺失，属工程目标，不能当作实测。**

---

## 5. 相关模型要点（一句话 + 出处）

- **SeeClick**（https://arxiv.org/abs/2401.10935 ，https://github.com/njucckevin/SeeClick ）：首个纯截图视觉 GUI agent 路线；核心贡献是 GUI grounding 预训练 + 自动化 grounding 数据整理，并发布首个真实跨端基准 ScreenSpot。在 ScreenSpot-Pro 论文 v1 端到端 1.1%（整屏高分辨率弱势）。
- **OS-Atlas**（https://arxiv.org/abs/2410.23218 ，https://osatlas.github.io/ ，https://github.com/OS-Copilot/OS-Atlas ）：13.58M 元素跨端 grounding 语料预训练；提供 Planner / Grounding / Action 三模式；模型 HF `OS-Copilot/OS-Atlas-Action-7B`，数据 `OS-Copilot/OS-Atlas-data`。架构上 planner 与 grounding 模块分离，是 §7 分层设计的直接参照。
- **CogAgent**（https://arxiv.org/abs/2312.08914 ，https://github.com/THUDM/CogAgent ）：18B 双低/高分辨率编码器，1120×1120 输入；ScreenSpot-Pro 论文 v1 端到端 7.7%；UI-Vision 实测延迟偏高（Layout 6.71 s、192 token，输出长）。
- **Qwen2.5-VL**（https://arxiv.org/abs/2502.13923 ）：动态分辨率 ViT + Window Attention；检测框/点定位输出**缩放后图空间绝对像素**；推荐鲁棒分辨率区间约 480×480～2560×2560，超出可能框漂移（阿里云文档）。
- **Qwen3-VL**：定位输出归一化 0–1000（0–999）相对坐标；factor=32（见 §3.2）。
- **UI-TARS-2**（https://arxiv.org/abs/2509.02544 ）：多轮 RL + 数据飞轮 + 混合 GUI 环境（文件系统/终端）；基准成绩见 §1。

---

## 6. 分层架构：大模型慢规划 + 小模型/UIA 快定位（如何把单步压到亚秒级）

### 6.1 公开依据（不是我们自己的设想）

1. **OS-Atlas 三模式**：Planner（规划）→ Grounding（输出 `<x,y>`）→ Action（执行）；grounding 预训练与动作微调分阶段。来源：https://osatlas.github.io/
2. **ScreenSeekeR 级联检索**：强 planner 先预测候选区域，逐级裁剪缩窄搜索区，grounding 模型只在窄图上定位；OS-Atlas-7B 准确率 18.9%→48.1%。高分辨率整屏的核心痛点是「目标相对尺寸小、搜索面积大」，缩窄搜索区是公开验证的主要提分手段。来源：https://arxiv.org/abs/2504.07981
3. **UI-TARS-desktop SDK 规划分离**：规划/推理模型产出步骤清单，执行模型逐步 `guiAgent.run(plan)`；执行循环只带最近 5 张截图控制上下文。来源：https://github.com/bytedance/UI-TARS-desktop/blob/main/docs/sdk.md
4. **本地结构化 grounding（UIA / DOM / SoM）**：OS-Atlas 论文对比 GPT-4o+SoM、GPT-4o+SeeClick 等框架；DOM/可访问性树在浏览器/桌面可控控件上可直接定位，无需 VLM。本仓库已有本地结构化线索：`src/executor/cdp-dom.js`（浏览器 DOM）、`src/local/zoom-in.js`（裁剪/放大，对应 ScreenSeekeR 思路）、`src/local/verify.js`、`src/local/text-match.js`（只读核查）。

### 6.2 单步延迟预算表（工程目标，非公开实测）

> 下列 ms 为**落地预算目标**；公开实测仅 §4.5 的 grounding 模型推理时间可参照。亚秒级目标只在「本地 UIA/DOM/SoM 或小模型 grounding 路由」上成立；云端大模型规划/推理步不纳入单步延迟预算（异步/步级）。

| 阶段 | 环节 | 目标预算 (ms) | 实现方式 / 路由 | 公开参照 |
|---|---|---|---|---|
| 1 | 截图采集 | 10–40 | 本地屏幕捕获（Windows Graphics Capture / ScreenCaptureKit 类），返回 base64 + DPR | SDK `operator.screenshot()` 约定；本仓库 Rust/native-win 侧 |
| 2 | 本地检测 / SoM / UIA 树 | 20–80 | 优先走 UIA 树 / DOM / 文本匹配；命中控件直接取边界框，不调 VLM | OS-Atlas 对比框架；本仓库 `cdp-dom.js` / `text-match.js` |
| 3 | 小模型 grounding（兜底） | 150–800（服务器 GPU）；本地 NPU/CPU 目标 <1000 | 仅当本地结构化未命中才调；可裁剪放大目标区（zoom-in）后再 grounding | OSAtlas-7B 0.76–0.95 s、UGround-7B 0.60 s（H100，§4.5） |
| 4 | 动作执行 | 10–60 | 输入注入（Rust/native-win helper），鼠标/键盘/滚动/热键 | nut-js Operator 路线；本仓库 `native-win` |
| 5 | 验证截图 / 比对 | 20–60 | 动作后轻量截图比对（元素出现/坐标稳定），失败则重试或上抛 | SDK 循环 `screenshot() → execute()` 每步复查 |
| **单步合计（本地/小模型路由）** | — | **目标 ≤ 1000（亚秒）** | 不含云端规划大模型往返 | — |

**关键降压手段（按收益排序）**
- 规划模型异步化：步骤清单在任务级生成，执行步不挂规划 LLM 往返；
- 上下文截断：截图历史保持 5 张（SDK `slice(-5)`），避免 prompt 随步数膨胀（遥测研究指出满帧截图重编码会快速吃满上下文，§4.5）；
- 路由优先序：UIA/DOM → 本地文本/模板/SoM → 小模型 grounding → 大模型兜底；
- 高分辨率先裁剪放大再 grounding（ScreenSeekeR 思路），减少小目标丢失；
- 坐标换算、DPR 缩放、取整在本地侧完成，模型请求只带必要图。

### 6.3 可直接照搬的参数表

| 参数 | 建议取值 | 依据 / 来源 |
|---|---|---|
| 截图历史条数 | 5（上限 10） | UI-TARS-desktop SDK `slice(-5)`；遥测研究 10 张滑窗上限 |
| 图像 factor | Qwen2.5-VL/UI-TARS-1.5=28；Qwen3-VL=32 | §3.2；qwen-vl-utils 源码；本仓库 `convention-ruler.js` |
| min/max pixels | 按模型版本：UI-TARS-1.5 `100×28² / 16384×28²`；Doubao `5120×28²`；Qwen3-VL `65536 / 16,777,216` | §3.2 常量表；`constants/vlm.ts` |
| 坐标约定 | 按模型版本枚举：1.0/Qwen2-VL=1000 归一化；1.5/Qwen2.5-VL=绝对像素；Qwen3-VL=1000 归一化 | §3.1 |
| DPR 处理 | 先按物理分辨率换算像素，再乘 `scaleFactor` | SDK `ExecuteParams.scaleFactor` |
| 动作超时 / 重试 | 执行 50–100 ms 超时；单步失败重试 1–2 次；整步最大循环 25（SDK 默认）/ 硬上限 100 | SDK `maxLoopCount`、`MAX_LOOP_COUNT` |
| 裁剪放大迭代 | 1–2 级（候选区→窄图），每级保留上下文边距 | ScreenSeekeR 级联检索 |
| 小模型触发条件 | 本地 UIA/DOM/文本未命中、且目标在当前屏可见 | 分层路由策略 |
| 动作空间 | 桌面：click/left_double/right_single/drag/hotkey/type/scroll/wait/finished；移动：long_press/open_app/press_home/press_back | §2.4 `prompt.py` |

### 6.4 落到本仓库 Node / Rust / C# 的模块映射

| 层 | 现有/目标模块 | 职责 | 对应开源参照 |
|---|---|---|---|
| Node 服务（`src/`，ESM，Node ≥20） | GUIAgent 编排循环、动作解析、坐标约定校准、步骤规划对接、截图历史管理、verify/zoom-in | 规划清单 → 逐步执行；本地路由判定；坐标反算与 DPR | `@ui-tars/sdk` GUIAgent/Operator；`action-parser`；`convention-ruler.js` |
| Rust native-win（`native-win/`，`codeskydive-native.exe`） | 截图采集、输入注入、UIA/控件树访问、本地结构化定位 | 阶段 1/2/4 的本地执行，避免每步调 VLM | nut-js Operator 路线；OS-Atlas 本地 grounding 模块 |
| C# app-win（`app-win/codeSkydive.Win.sln`） | 命令栏/HUD、动作点框视觉反馈（visualizer 叠加）、设置、生命周期 | 阶段 5 反馈展示；不承担推理 | `visualizer`（Midscene fork）；`apps/ui-tars` renderer |

---

## 7. 风险与注意事项

- **坐标版本错配是最高发 bug**：1.0 与 1.5、Qwen2.5-VL 与 Qwen3-VL 约定不同；上线前用固定标定图（如本仓库 `convention-ruler.js` 的 1280×800 五点尺子）盲测校准，按中位像素误差选约定。
- **分辨率/像素上限按模型版本取值**：混用 min/max_pixels 会导致缩放尺寸错误、坐标漂移；宽高比 >200 需显式报错或降采样。
- **准确率与延迟口径分离**：ScreenSpot-Pro 只给准确率；任何延迟数字必须标注基准、硬件（H100/本地）、实现（Transformers/vLLM/API）与 token 数。
- **整屏高分辨率是当前开源模型弱项**：图标/小目标准确率明显低于文本；专业软件场景优先裁剪放大 + 本地结构化定位。
- **闭源模型边界**：豆包/Seed 系列通过 OpenAI 兼容协议接入；开源模型权重可本地部署，但本调研未下载任何权重、未跑本地推理。

---

## 8. 参考 URL 清单

**UI-TARS 模型与桌面栈**
- 模型仓库：https://github.com/bytedance/UI-TARS
- 桌面栈仓库：https://github.com/bytedance/UI-TARS-desktop
- 坐标教程：https://github.com/bytedance/UI-TARS/blob/main/README_coordinates.md
- 动作解析器（Python）：https://github.com/bytedance/UI-TARS/blob/main/codes/ui_tars/action_parser.py
- prompt 模板：https://github.com/bytedance/UI-TARS/blob/main/codes/ui_tars/prompt.py
- SDK 文档：https://github.com/bytedance/UI-TARS-desktop/blob/main/docs/sdk.md
- TS 动作解析器：https://github.com/bytedance/UI-TARS-desktop/blob/main/packages/ui-tars/action-parser/src/actionParser.ts
- TS 常量：https://github.com/bytedance/UI-TARS-desktop/blob/main/packages/ui-tars/shared/src/constants/vlm.ts
- Operator（nut-js）：https://github.com/bytedance/UI-TARS-desktop/tree/main/packages/ui-tars/operators/nut-js
- 视觉化包：https://github.com/bytedance/UI-TARS-desktop/tree/main/packages/ui-tars/visualizer
- Agent-infra（MCP/浏览器）：https://github.com/bytedance/UI-TARS-desktop/tree/main/packages/agent-infra

**论文**
- UI-TARS（2501.12326）：https://arxiv.org/abs/2501.12326
- UI-TARS-2（2509.02544）：https://arxiv.org/abs/2509.02544
- Qwen2.5-VL 技术报告（2502.13923）：https://arxiv.org/abs/2502.13923
- SeeClick（2401.10935）：https://arxiv.org/abs/2401.10935
- OS-Atlas（2410.23218）：https://arxiv.org/abs/2410.23218
- CogAgent（2312.08914）：https://arxiv.org/abs/2312.08914
- ScreenSpot-Pro（2504.07981）：https://arxiv.org/abs/2504.07981 ；HTML：https://arxiv.org/html/2504.07981v1
- UI-Vision 延迟基准（2503.15661）：https://arxiv.org/html/2503.15661v2
- UI-TARS 家族遥测研究（2612.02758）：https://arxiv.org/pdf/2612.02758

**模型/数据/基准**
- ScreenSpot-Pro leaderboard：https://gui-agent.github.io/grounding-leaderboard/
- OS-Atlas 主页：https://osatlas.github.io/ ；代码：https://github.com/OS-Copilot/OS-Atlas
- SeeClick 代码：https://github.com/njucckevin/SeeClick
- CogAgent 代码：https://github.com/THUDM/CogAgent
- Qwen 视觉定位坐标说明（阿里云）：https://help.aliyun.com/zh/model-studio/vision
- Qwen3-VL 0–1000 坐标佐证：https://dev.to/yusuke_post/object-detection-with-an-edge-vlm-finding-objects-by-words-with-qwen3-vl-4b-5dki
- qwen-vl-utils smart_resize 源码：https://raw.githubusercontent.com/QwenLM/Qwen2.5-VL/main/qwen-vl-utils/src/qwen_vl_utils/vision_process.py
