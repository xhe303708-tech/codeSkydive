# Lane 2 调研：Anthropic Claude Computer Use 官方规范与落地参数建议

> 调研性质：严格只读调研。网络来源为 Anthropic 官方文档/官方博客/官方公告，以及可佐证工具版本矩阵的云厂商文档；本地仓库仅做只读对照（`src/vision/`、`src/point/`、`native-win/`），未修改任何文件。
> 调研日期：2026-12-25。所有数值均以本次抓到的官方原文为准；官方未明确写出的内容，一律标注为"工程做法"，不冒充官方事实。
> 适用范围：`computer_20241022` / `computer_20250124` / `computer_20251124` / `computer_toolset_20260801` 四代工具规范；Claude 3.5 Sonnet → 4.x / 5.x 模型家族；Claude for Chrome（浏览器侧产品形态，与桌面 computer use 区分）。

---

## 1. 结论速览（先读这段）

1. **截图必须在发送前自行缩放到模型档位阈值以内**；超限时 API 会把图内部降采样（旧档）或直接拒绝（20260801 toolset），导致模型看到的图与执行器坐标空间不一致——这是高分辨率下误点的**首要原因**。官方原文："The single highest impact optimization is also one of the simplest: pre downscale your screenshots before sending them to the API."
2. **坐标原点为发送截图的左上角，单位是截图像素**；`zoom` 之后模型仍用整屏坐标系表达坐标，不切到放大图坐标系。坐标必须按"屏幕尺寸 / 截图尺寸"的比例反算回真实屏幕再执行。
3. **官方原生不支持"一个 tool_use 调用里打包多个原子动作"**；官方的批量（batch action）是**同一响应里返回多个 `tool_use` block**，执行器**按顺序串行**跑、首个失败即停、每个 block 必须回一个 `tool_result`。把动作压进单个自定义 `computer_batch` 工具是**工程做法**，不是官方规范。
4. **官方推荐起步分辨率 1280×720**（桌面通用也可用 1024×768；Web 应用可用 1280×800 / 1366×768）；Opus 4.7 档可从 1080p 起步；低于 960×540 细节丢失，4.6 家族避免 1920×1080 以上。
5. **网格坐标叠加、截图分块（tiles/quadrants）两种"增强定位"做法，官方内部实测均无稳定增益**；官方提供的区域细看机制是 `zoom` 动作（`region` 框选）。
6. **动作后必须回截图让模型自检**；官方建议提示词要求"每步先截图、一句话陈述所见与成败，确认正确再继续"。`wait` 动作可在动作间暂停，时长上限 300 秒。
7. 模型选择：纯机械点击 Sonnet 4.6 空间精度更好、抗重度降采样更强；Opus 4.7 精度追平且分辨率预算更高；Haiku 4.5 优先低延迟。Thinking effort：4.6 家族默认 `medium`，Opus 4.7 默认 `high`。

---

## 2. 工具版本谱系与模型支持（官方事实）

### 2.1 四代工具类型与 beta header

| 工具类型 | beta header | 支持模型（官方文档原文范围） | 输入 schema 要点 | 来源 |
|---|---|---|---|---|
| `computer_20241022` | `computer-use-2024-10-22` | Claude Sonnet 3.5 v2（已弃用） | 动作名放在 `input.action` 内；`display_width_px` / `display_height_px` / `display_number` 在工具声明里 | AWS Bedrock 文档矩阵、LiteLLM 文档；官方公告 2024-10-22 |
| `computer_20250124` | `computer-use-2025-01-24` | Sonnet 4.5、Haiku 4.5、Opus 4.1、Sonnet 4（弃用）、Opus 4（弃用）、Sonnet 3.7 | 新增 scroll / 拖拽 / 多击 / 鼠标按下抬起 / `hold_key` / `wait` | docs.anthropic.com 官方文档 |
| `computer_20251124` | `computer-use-2025-11-24` | Opus 4.7、Opus 4.6、Sonnet 4.6、Opus 4.5 | 在 20250124 基础上新增 `zoom`；`enable_zoom: true` 开关 | docs.anthropic.com 官方文档 |
| `computer_toolset_20260801` | **无 beta header**（标准 Messages API） | Opus 5.5 / Sonnet 5.5 / Haiku 5.5 等最新模型；`computer_toolset_20260801` 与 `browser_toolset_20260801` | 17 个成员工具；动作名在 `tool_use.name`，带 `toolset_name: "computer"`；输入里**没有** `action` 字段；不再接收 `display_width_px/display_height_px/display_number/enable_zoom`；zoom 由 `configs` 控制 | platform.claude.com 官方文档；AWS Bedrock 矩阵 |

官方迁移要点（20251124 → 20260801，platform 文档"Migrate from `computer_20251124`"）：
- 去掉 beta header；工具条目 `type` 改为 `computer_toolset_20260801`，删除 `name / display_width_px / display_height_px / display_number / enable_zoom`。
- 动作标识从 `input.action` 移到 block 的 `name`，并新增 `toolset_name`；示例对照：
  - 旧：`{"type":"tool_use","name":"computer","input":{"action":"left_click","coordinate":[500,300]}}`
  - 新：`{"type":"tool_use","name":"left_click","toolset_name":"computer","input":{"coordinate":[500,300]}}`
- 循环必须遍历响应里**每一个** `tool_use` block（不能只读第一个）；结果每条都要回 `tool_result` 并带上 `toolset_name: "computer"`。
- `key` 成员新增可选 `repeat`（1–100，默认 1），旧处理器若忽略未知字段会只按一次处理。

> 来源：
> - https://docs.anthropic.com/en/docs/build-with-claude/computer-use
> - https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool
> - https://docs.aws.eu/bedrock/latest/userguide/computer-use.html

### 2.2 官方内置成员动作（20260801 toolset，17 个成员）

| 成员 | 输入参数 | 说明（官方原文要点） |
|---|---|---|
| `screenshot` | `{}` | 捕获整屏并回传图片 |
| `zoom` | `region: [x0, y0, x1, y1]`（左上、右下） | 只截取该区域全分辨率回看，按常规截图尺寸等比缩放、保持宽高比；用于小字号/密集 UI |
| `left_click` | `coordinate: [x,y]`（可省略，省略=当前光标处）；`text` 可选修饰键 `shift/ctrl/alt/super` 或 `ctrl+shift` 组合 | 左键点击；`text` 修饰键仅在本次点击/滚动期间按住 |
| `right_click` / `middle_click` / `double_click` / `triple_click` | 同 `left_click` | 其他鼠标键与多击 |
| `left_click_drag` | `start_coordinate: [x,y]`；`coordinate: [x,y]`；`text` 可选 | 按下→拖拽→释放 |
| `mouse_move` | `coordinate: [x,y]` | 仅移动不点击（如悬停） |
| `cursor_position` | `{}` | 以文本回当前光标 `[x,y]`，如 `X=512, Y=384` |
| `scroll` | `scroll_direction: "up"/"down"/"left"/"right"`；`scroll_amount`（滚轮格数）；`coordinate` 可选；`text` 可选 | 在指定坐标处滚动 |
| `type` | `text` | 向当前键盘焦点输入字面量文本 |
| `key` | `text`：键名或 `+` 组合（`Return`、`ctrl+s`、`alt+Tab`）；`repeat` 可选 1–100，默认 1 | 按键或组合键 |
| `hold_key` | `text`；`duration`（秒，上限 300） | 长按指定时长 |
| `wait` | `duration`（秒，上限 300） | 下一动作前暂停，例如等应用加载 |

> 20250124 及更早版本没有 `zoom`；`zoom` 在 20251124 上需工具声明 `enable_zoom: true`（默认 `false`），在 20260801 上默认全开、用 `configs: {"zoom": {"enabled": false}}` 关闭。
> 来源：https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool

---

## 3. 截图缩放阈值与官方建议分辨率（核心数值）

### 3.1 图像尺寸上限（分模型档位，官方原文数值）

| 档位 | 代表模型 | 长边上限 | 总像素 / 视觉 token 上限 | 超限行为 |
|---|---|---|---|---|
| 旧档（20250124 / 20251124 及 4.6 家族） | Sonnet 4.5、Haiku 4.5、Opus 4.1/4.6、Sonnet 4.6、Opus 4.5 | **1568 px** | **约 1.15 MP（1,150,000 px）** | API 内部降采样后模型才看到图（静默失真） |
| 高档（Opus 4.7 及以后、`computer_toolset_20260801` 全系） | Opus 4.7、Opus 5.5、Sonnet 5.5、Haiku 5.5 等 | **2576 px** | **4784 视觉 token**，换算 `⌈width/28⌉ × ⌈height/28⌉`，约 **3.75 MP** | 20260801 toolset **不降采样**；超限 `tool_result` 图片直接校验报错 |

官方原文（best practices 博客）：
- "For our Claude 4.6 model family, the API's limits are: Max long edge: 1568 pixels; Max total pixels: 1.15 megapixels; Images exceeding either limit get internally downscaled."
- "Our Opus 4.7 model supports higher resolution. The limits are: Max long edge: 2576 pixels; Max total pixels: 3.75 megapixels."
- platform 文档："Claude Opus 4.7 and later models … accept up to 2,576 pixels on the long edge and 4,784 visual tokens total (`⌈width / 28⌉ × ⌈height / 28⌉`, approximately 3.75 megapixels). Earlier models accept up to 1,568 pixels on the long edge and approximately 1.15 megapixels total."

### 3.2 官方建议分辨率

| 场景 | 建议分辨率 | 备注 / 边界 |
|---|---|---|
| 通用桌面任务 | **1024×768** 或 **1280×720** | platform 文档原文："For general desktop tasks, use 1024x768 or 1280x720" |
| Web 应用 | **1280×800** 或 **1366×768** | platform 文档原文："for web applications, use 1280x800 or 1366x768" |
| 起步默认（best practices 博客） | **1280×720** | "Start with 1280x720. This is a safe, practical default for most use cases. It uses about 80% of the pixel budget, stays well within both the long edge and total pixel limits, and is a standard resolution that models have seen during training." |
| Opus 4.7 起步 | **1080p** | "If you are using Opus 4.7, we recommend starting with 1080p, as this brings a meaningful quality lift over 720p" |
| 应避免 | 原生未缩放分辨率；**低于 960×540**；4.6 家族 **1920×1080 及以上** | 原生分辨率是误点最常见原因；过低分辨率小元素识别不出来；4.6 家族 1080p 以上超像素预算会被静默降采样；4K 必须先缩 |
| 编码格式 | base64 PNG 或 JPEG；大图考虑压缩 | platform 文档原文；并建议附带时间戳/显示状态等元数据 |

### 3.3 缩放算法（官方给出的比例因子公式，旧档 1568 / 1.15 MP）

官方 Python 伪代码（docs.anthropic.com，`get_scale_factor`）：

```python
import math
def get_scale_factor(width, height):
    long_edge = max(width, height)
    total_pixels = width * height
    long_edge_scale = 1568 / long_edge
    total_pixels_scale = math.sqrt(1_150_000 / total_pixels)
    return min(1.0, long_edge_scale, total_pixels_scale)

# 截帧时：scale = get_scale_factor(screen_w, screen_h)
# scaled_w = int(screen_w * scale); scaled_h = int(screen_h * scale)
# 缩放后再发给 Claude；回收坐标时反算：
# screen_x = x / scale ; screen_y = y / scale
```

高档（2576 / 3.75 MP 或 4784 token）把常数换成对应档位即可；platform 文档提示高档应按视觉 token 预算（`⌈w/28⌉×⌈h/28⌉`）取尺寸，而不是只看总像素。

"max API fit"保宽高比算法（best practices 博客，避免把非原生比例硬塞进 4:3）：

```python
def compute_max_api_fit(native_w, native_h):
    aspect = native_w / native_h
    h_from_pixels = math.sqrt(MAX_PIXELS / aspect)
    w_from_pixels = h_from_pixels * aspect
    if native_w >= native_h:
        w = min(w_from_pixels, MAX_LONG_EDGE); h = w / aspect
    else:
        h = min(h_from_pixels, MAX_LONG_EDGE); w = h * aspect
    w = min(w, native_w); h = min(h, native_h)   # 绝不放大
    return int(w), int(h)
```

### 3.4 高 DPI / Retina / 缩放因子陷阱（官方事实）

- **macOS Retina**：截图设备像素比为 2，图片是逻辑坐标 2 倍分辨率。官方建议：要么发送前先把截图缩 2 倍，要么把模型返回坐标先折半再点击。
- **Windows 对应项（工程做法，对齐官方原则）**：Win11 显示缩放（100%/125%/150%）与多显示器 DPI 不一致时，截帧位图尺寸、逻辑窗口坐标、物理光标坐标三者必须显式换算；执行器截帧前先确认截图位图与坐标空间是同一套像素尺度，等价于官方"Retina 2x"处理。
- 官方博客另点名：Mac 浏览器用 DPR=2 截到的图容易是屏幕坐标 2 倍分辨率，属同类问题。

---

## 4. 坐标系与坐标反算（官方事实 + 落地公式）

### 4.1 官方坐标约定（原文要点）

- **原点**："Coordinates are in screenshot pixels. Every `coordinate`, `start_coordinate`, and `region` value, and the position that `cursor_position` reports, is in the pixel space of the full-display screenshots you return, with the origin at the top left."
- **zoom 不换坐标系**："Zoom images don't change this: after a `zoom`, Claude still expresses coordinates in the full screenshot's space, never relative to the zoomed image."
- **缩放后必须反算**："If you scale screenshots down before returning them, scale Claude's coordinates back up before applying them to the real display."
- 旧版工具声明里的 `display_width_px / display_height_px` 必须**与实际发送图片的尺寸完全一致**；不一致会造成"点击朝一个方向持续偏移"。20260801 toolset 不接收这两个字段，坐标空间就是你回传截图的像素空间。

### 4.2 坐标反算公式（可直接照搬）

设：真实屏幕 `screen_w × screen_h`；实际发送截图 `display_w × display_h`；模型返回 `(api_x, api_y)`。

```text
scale_x = screen_w / display_w
scale_y = screen_h / display_h
screen_x = round(api_x * scale_x)
screen_y = round(api_y * scale_y)
```

官方博客等价写法（按轴向分别缩放）：

```python
screen_x = int(api_x * (screen_w / display_w))
screen_y = int(api_y * (screen_h / display_h))
```

等比缩放时 `scale_x == scale_y == 1/scale`，可简化为 `screen_x = api_x / scale`。

**边界校验（官方实现建议）**：坐标越界或动作执行失败时，回与正常结果同构的 `tool_result`，并说明出错原因；platform 文档示例：`if not (0 <= x < display_width and 0 <= y < display_height): return False, "Coordinates out of bounds"`。

### 4.3 "点击元素中心"是哪一方的约定？

- **官方未规定"必须点元素几何中心"**：模型返回的坐标就是它判定的目标点，执行器在该点按下即可。
- **工程做法（非官方规范）**：执行器侧可对已知可点目标（按钮、复选框）保留包围盒兜底——当模型坐标落在包围盒边缘附近时，改为包围盒中点点击；这与官方"目标越小越容易脱靶"的诊断一致，但属于 harness 层容错，不要写进对模型的承诺。

---

## 5. 一次 tool_use 多个原子动作：官方事实 vs 工程做法（重点辨析）

### 5.1 官方事实：batch action = 多个 `tool_use` block，串行执行

- 官方原文："Claude can plan a short sequence of actions, such as click, type, and then take a screenshot, and return them together in one response. This is called a batch action; it uses the same response shape as parallel tool use with one difference: you run the blocks in order rather than concurrently."
- 响应形态：一个 assistant 消息的 `content` 数组里并排多个成员 `tool_use` block（示例：`left_click` → `type` → `screenshot`），各自带 `toolset_name: "computer"`。
- **执行规则（官方强制）**：
  1. **按 `content` 出现顺序串行跑**，不要并发；后续动作依赖前序动作的焦点/状态。
  2. **首个失败即停止**："Run blocks in order and stop at the first failure. Later actions in a batch usually depend on earlier ones."
  3. **每个 block 都必须回 `tool_result`**，按 `tool_use_id` 配对；漏答任一 block 会被 `invalid_request_error` 拒绝。
  4. 失败块：`is_error: true` + 文本描述；同批后续未执行块：`is_error: true`，内容固定为 `"Not executed: an earlier computer action in this turn failed."`（browser use 有自己的 halt 文案）。
  5. 结果块必须回显 `toolset_name: "computer"`；缺失或与调用块不一致会被拒。
  6. 只有 `screenshot` / `zoom` 结果需要图片；其余成员回短文本（如 `OK`）即可；`cursor_position` 回坐标文本。
- **批次收尾惯例**："Claude typically finishes a batch with `screenshot`"；若批次没以截图收尾，执行器可在最后一个结果块上**附加一张截图**，让模型总能看到当前屏幕状态，省一轮往返；也可在系统提示里要求"End each group of actions with a screenshot so you can verify the result before continuing."

### 5.2 官方不支持什么

- 官方**没有**"单个 tool_use 输入里挂一个动作数组、一次调用跑多步"的 computer use 原生结构。20241022 的 `input.action` 也只是单动作。
- 若你的循环一轮只能跑一个动作，可在 `tool_choice` 设 `disable_parallel_tool_use: true`，模型每轮最多返回一个成员 block（platform 文档"Disable parallel tool use"）。

### 5.3 工程做法（非官方）

- **自定义 `computer_batch` / `browser_batch` 包装工具**：best practices 博客提到部分集成在标准工具之外额外暴露批量工具；当观察到模型本可批处理却在链式单发调用时，可在工具结果后追加一条系统级提示："Remember you can use `computer_batch` to combine sequential actions in a single tool call when they don't depend on intermediate screenshots." 这是 harness 侧编排，Anthropic 官方工具规范本身不含此成员。
- 对照本地仓库：`src/vision/computer-use.js` 的 `parseComputerCalls` 把一个 `computer_call` 的 `actions[]` 规整为有序内部动作描述符（兼容 legacy 单 `action`），属同类"批量归一化"工程层；落到 Anthropic 规范时，应按 5.1 的多 block 串行语义对接。

---

## 6. 动作后截图、等待与稳定性判定

### 6.1 官方机制

- **`wait` 成员**：`duration` 秒，上限 300 秒；"Pause before the next action, for example, while an application loads."
- **逐条自检提示词**（docs.anthropic.com 原文，可直接用于 system prompt / 用户指令）：
  > "After each step, take a screenshot and carefully evaluate if you have achieved the right outcome. Explicitly show your thinking: 'I have evaluated step X...' If not correct, try again. Only when you confirm a step was executed correctly should you move on to the next one."
  - platform 文档变体："After each step, take a screenshot and carefully evaluate if you have achieved the right outcome. State in one sentence what the screenshot shows and whether the step succeeded. If it didn't, try again. Only when you confirm a step was executed correctly should you move on to the next one."
- **动作后必回截图**：批次通常以 `screenshot` 收尾；执行器兜底可在最后结果附截图（见 5.1）。
- **文本先于图片**：构造用户轮次 `content` 数组时，指令文本放在截图之前——"Providing the target description before the image is processed improves click accuracy."

### 6.2 稳定性判定（工程做法，官方未给像素级阈值）

官方只提供 `wait` 与"截图自检"，**未规定**截帧后等待多少毫秒、也未规定像素差分阈值。落地建议（工程层，可按实测调）：

| 工程参数 | 建议起始值 | 说明 |
|---|---|---|
| 动作后默认截帧前等待 | 200–500 ms | 给窗口动画/焦点切换留时间；`wait` 动作用于显式长等待（应用加载、弹窗出现），上限沿用官方 300 s |
| 像素稳定判定 | 连续 2 帧位图差分低于阈值即提前放行 | 替代固定 sleep；与本地 `src/vision/computer-use.js` 注释一致："adaptive pixel-settle early stop is the executor's job" |
| 滚动/点击后等待 | 滚动后 300–600 ms；下拉菜单/右键菜单出现后 100–300 ms | 工程经验值，需在目标 UI 上校准 |
| 单轮最大迭代 | 官方 agent loop 示例 `max_iterations: 10`，仅作防失控下限 | 官方："Add iteration limit to prevent infinite loops"；长任务应自行上调并配合成本上限 |

### 6.3 本地对照（只读）

- `src/vision/computer-use.js`：`wait` 动作钳制 10 s（`clampWait`，0–10000 ms），`settle: true` 表示由执行器做自适应像素稳定；拖拽插值默认 16 个物理点。
- `src/vision/coords.js`：坐标约定分 `pixels / norm1000 / norm1000yx / norm1`；Anthropic 档对应 `pixels`（发送图片绝对像素），`modelToFrame/frameToModel` 负责模型空间与未裁剪源像素互转。

---

## 7. 常见误点原因与规避（官方诊断表 + 补充）

### 7.1 官方诊断表（docs.anthropic.com / platform 文档）

| 症状 | 可能原因 | 规避做法 |
|---|---|---|
| 点击朝一个方向持续偏移 | `display_width_px/display_height_px` 与实际发送图片尺寸不符；图片超 API 限制被静默降采样；content 顺序是图先文后 | 显示尺寸严格等于缩放后截图；发送前预缩到限制内；文本指令放到图片前 |
| 大致区域对、但脱靶 | 目标很小（复选框、图标、开关）；4K+ 源图降采样丢细节；宽高比被强行拉伸 | 开启 `zoom`；低 DPI 截帧或先裁剪相关区域；缩放时保持原生宽高比 |
| 点到完全错误的元素 | 指令模糊；附近存在视觉相似元素；UI 过于复杂 | 用位置化描述（"the blue Submit button in the bottom-right of the form"）；把复杂交互拆成小步；补充页面布局上下文 |
| 整体精度都差 | 截图超 API 限制；4K+ 源压缩比极端；分辨率过低丢细节 | 预缩到限制内；4.6 家族 Sonnet 比 Opus 4.6 更抗重度降采样；以 1280×720 为基线，损失大再上 `compute_max_api_fit` |

### 7.2 其他官方提示的易错点

- **下拉框、滚动条**：鼠标操作可能困难，官方提示改用键盘快捷键（docs.anthropic.com 第 3 条）。
- **滚动不生效**：用 `Page Down` 等键盘替代；`scroll` 支持方向与格数。
- **表格/电子表格**：用 `left_mouse_down` / `left_mouse_up` 细粒度鼠标控制 + 修饰键组合选单元格；复杂操作可能需要多次尝试。
- **提示注入**：网页/截图里的指令可能覆盖用户指令；敏感操作（ Cookie 同意、支付、条款确认）应人工确认；官方分类器会自动扫描截图中的注入迹象，必要时引导模型先请求确认。
- **短寿命 UI 看不到**：模型是"截图翻页簿"式观察，可能错过短时弹出的通知/菜单；系统级下拉若不在视口内，应走 DOM/键盘等替代路径。

### 7.3 官方实测"没用"的优化（避免走弯路）

best practices 博客原文："We experimented on internal evaluations with several popular optimization techniques and did not find consistent uplift"：
- **截图分块（quadrants / tiles 分别发送）**：未提升点击精度。
- **截图上叠加坐标网格**：未产生可靠增益。
- **缩放算法选择**：PIL LANCZOS、`sips` 等常见算法结果一致，用栈里最方便的即可。

> 推论（工程层）：定位增强应优先靠 `zoom` 区域细看、保持宽高比、降低源 DPI/裁剪局部；不要指望网格水印或分块喂图。

---

## 8. 模型选择与 thinking effort（官方建议）

### 8.1 点击精度与模型档位

- **Sonnet 4.6**：机械点击更精确（空间精度更好、近失更少），重度降采样下更稳健；多数任务的推荐起步模型，兼顾精度、推理与成本。
- **Opus 4.6**：推理更强，点击精度弱于 Sonnet 4.6。
- **Opus 4.7**：点击精度追平 Sonnet 4.6，分辨率预算更高（更少降采样）；需要强推理 + 高分辨率源图时选它。
- **Haiku 4.5**：延迟优先场景。
- 编排模式：可由推理模型做规划/决策，Sonnet/Haiku 执行机械点击（orchestrator + sub-agent，工程做法）。

### 8.2 Thinking effort 建议（官方内部基准）

| 模型 | 默认 effort | 其他场景 |
|---|---|---|
| Opus 4.7 | `high`（接近最高成功率，输出 token 约为 `max` 一半） | 高吞吐/成本敏感：`low`；复杂一次性任务、必须一次做对：`max` |
| Sonnet 4.6 / Opus 4.6 | `medium`（精度/成本最佳平衡；配合重试可在一半 token 成本下追平 `high`） | 避免 `max`（UI 任务上不提升精度只增成本）；成本敏感可试 `low`（输出 token 比关思考还少） |

### 8.3 token 开销参考（官方定价页口径）

- computer use beta 给系统提示增加 **466–499 tokens**。
- Claude 4.x 工具定义输入开销 **735 tokens**。
- 每张截图约 **1000–1800 tokens**（视分辨率）；200k 上下文在不到 100 张截图内可能填满。
- 上下文管理工程做法：滚动缓冲只留最近 `keep_n=3` 张截图、每 `interval=25` 轮批量裁剪旧图（保持前缀字节稳定以命中 prompt cache）；更长会话配合 LLM 压缩摘要。

---

## 9. Claude for Chrome（浏览器产品形态，与桌面 computer use 区分）

- **定位**：Anthropic 官方 Chrome 扩展（侧栏），可读页面、点击、输入、填表、跨标签导航；由 Sonnet 4.5 驱动，面向付费方案（Pro/Max/Team/Enterprise）桌面 Chrome；从 Claude Desktop(Cowork)、Claude Code 也可驱动。
- **与 computer use 的边界**：页面内任务优先用 browser use 工具（读页面本身、不需要整桌面环境）；桌面/应用级控制才走 computer use。官方 browser use 工具文档：https://platform.claude.com/docs/en/agents-and-tools/tool-use/browser-use-tool
- **权限模式（产品侧）**：手动确认 / 自动批准 / 全部跳过；敏感动作（购买等）默认需确认；官方仍提示提示注入风险，建议先在独立浏览器档案、受信站点使用。
- 来源：
  - https://claude.com/claude-for-chrome
  - https://academy.claude.com/tutorials/simplify-your-browsing-experience-with-claude-for-chrome

> 对我们执行器的含义：Web 自动化优先走 CDP/DOM 通道（本地已有 `src/executor/cdp-*.js`、`mcp-browser.js`），把视觉点击留给真正的原生应用窗口；这与官方"页面内用 browser use、桌面上用 computer use"的分层一致。

---

## 10. 落地到 codeSkydive Windows 执行器的参数与算法表

> 目标栈：C# WinUI 3 控制 HUD + Node 服务（`src/`，纯 JS ESM）+ Rust `native-win`（`codeskydive-native.exe`，协议见 `docs/windows-executor.md` 同类契约）。下表"建议值"可直接抄进执行器配置；"来源"列对应官方 URL（见第 11 节编号）。区分：**官方**= 官方文档/博客明确数值；**工程**= 官方原则映射到 Windows 栈的本地实现建议。

### 10.1 工具与请求参数

| 参数名（执行器侧） | 建议值 | 适用模型 / 档位 | 依据 | 来源 |
|---|---|---|---|---|
| 工具类型 `tool.type` | 新接入优先 `computer_toolset_20260801`；旧档 `computer_20251124`；兼容老模型 `computer_20250124`；`computer_20241022` 仅遗留对接 | 按模型档位选 | 官方版本谱系 | [1][2][5] |
| beta header | 20260801：**不带**；20251124：`computer-use-2025-11-24`；20250124：`computer-use-2025-01-24` | 对应工具版本 | 官方迁移说明 | [1][2] |
| 截图长边上限 `MAX_LONG_EDGE` | 旧档 **1568**；高档 **2576** | 旧档 4.6 家族；高档 Opus 4.7+/5.x | 官方图像上限 | [1][2][3] |
| 截图总像素上限 `MAX_PIXELS` | 旧档 **1,150,000**；高档 **≈3,750,000**（或按 4784 token：`⌈w/28⌉×⌈h/28⌉`） | 同上 | 官方图像上限 | [2][3] |
| 发送截图分辨率 `display_w × display_h` | 基线 **1280×720**；桌面可选 1024×768；Web 可选 1280×800/1366×768；Opus 4.7 档可 1080p；下限不低于 960×540；4.6 家族不超过 1920×1080 | 全部 | 官方建议分辨率 | [1][2][3] |
| `display_width_px / display_height_px` | 仅旧档工具声明需要；必须等于**实际发送位图**尺寸；20260801 不传 | 旧档 | 官方诊断：尺寸不符导致持续偏移 | [1][2] |
| `enable_zoom` / `configs.zoom.enabled` | 实现了 zoom 就开；未实现则旧档保持 `false`、新档 `configs: {"zoom":{"enabled":false}}` | 20251124 / 20260801 | 官方成员开关 | [1][2] |
| 图片编码 | base64 PNG（小图可用 JPEG）；大图先压缩 | 全部 | 官方截图处理建议 | [2] |
| 内容顺序 | 文本指令 → 截图 image block | 全部 | 官方：先文后图提升点击精度 | [1][3] |
| thinking effort | 4.6 家族 `medium`；Opus 4.7 `high`；成本敏感 `low` | 对应模型 | 官方基准建议 | [1][3] |
| 单轮最大迭代 `max_iterations` | 起步 ≥10（防失控下限）；长任务按成本上限上调 | 全部 | 官方 loop 示例 | [1] |
| 批次执行模式 | 多 block **串行**、首败即停、每 block 回 `tool_result` 并带 `toolset_name` | 全部 | 官方 batch action 规则 | [2] |
| 关闭批量（备选） | `tool_choice.disable_parallel_tool_use = true`，一轮一动作 | 全部 | 官方并行工具开关 | [2] |

### 10.2 坐标换算与执行器算法

| 环节 | 算法 / 公式 | 适用范围 | 依据 | 来源 |
|---|---|---|---|---|
| 截帧缩放因子（旧档） | `long_edge_scale = 1568 / max(w,h)`；`pixel_scale = sqrt(1_150_000 / (w·h))`；`scale = min(1.0, long_edge_scale, pixel_scale)` | 旧档 | 官方 `get_scale_factor` | [1] |
| 截帧缩放因子（高档） | 常数换 2576 / 3.75 MP；高档按 `⌈w/28⌉×⌈h/28⌉ ≤ 4784` 校核 | Opus 4.7+/5.x | 官方 token 预算 | [2] |
| 截图尺寸（保宽高比） | 用 `compute_max_api_fit`（3.3 节）；**绝不放大**；保持原生宽高比 | 全部 | 官方 max API fit | [3] |
| 坐标反算 | `scale_x = screen_w / display_w`；`scale_y = screen_h / display_h`；`screen_x = round(api_x·scale_x)`；`screen_y = round(api_y·scale_y)` | 全部 | 官方坐标缩放公式 | [1][3] |
| 坐标系 | 原点截图左上角，单位截图像素；`zoom` 后仍用整屏坐标 | 全部 | 官方坐标约定 | [2] |
| Windows DPI 换算 | 截帧位图尺寸、逻辑窗口坐标、物理光标坐标三者统一尺度；多显示器/125%·150% 缩放在 `native-win` 输入层显式折算（对齐 Retina 2x 原则） | Windows 工程层 | 官方 Retina 原则的平台映射 | [1][3] |
| 边界校验 | 点击前校验 `0 ≤ x < screen_w`、`0 ≤ y < screen_h`；越界/失败回 `is_error` + 文本 | 全部 | 官方错误处理 | [2] |
| 修饰键 | `super` 映射 Windows 键；组合键 `+` 拼接；修饰键仅在本次点击/滚动期间按住 | 全部 | 官方成员参数 | [2] |
| `key.repeat` | 1–100，默认 1；处理器必须识别该字段，不能只按一次 | 20260801 | 官方迁移要点 | [2] |
| `wait / hold_key` 时长 | 上限 300 s；本地 `wait` 工程钳制可沿用 10 s 上限 + 自适应 settle | 全部 | 官方上限；本地工程钳制 | [2][本地 `computer-use.js`] |
| 动作后等待 | 点击/滚动后 200–600 ms 再截帧；连续 2 帧像素差分稳定即提前放行（工程阈值，按 UI 校准） | 工程层 | 官方未给阈值，仅给 `wait` 与自检机制 | [1] |
| 小目标策略 | 密集 UI 启用 `zoom`；必要时裁剪局部再缩；键盘/Tab 导航替代微小目标；目标包围盒中点兜底为工程容错 | 全部 | 官方小目标建议 + 工程兜底 | [1][2][3] |

### 10.3 提示词可直接抄用的英文句段

- 每步自检（system prompt）：
  > "After each step, take a screenshot and carefully evaluate if you have achieved the right outcome. State in one sentence what the screenshot shows and whether the step succeeded. If it didn't, try again. Only when you confirm a step was executed correctly should you move on to the next one."
- 批次收尾：
  > "End each group of actions with a screenshot so you can verify the result before continuing."
- 位置化描述要求：指令中带方位与视觉属性，例如 "the blue Submit button in the bottom-right of the form"；避免裸 "click Submit"。
- 键盘优先：下拉框/滚动条/微小组件优先提示模型用键盘快捷键或 Tab 导航。

---

## 11. 引用 URL（均为可直接打开的官方/一手来源）

1. Anthropic 官方文档 — Computer use tool（docs.anthropic.com）：https://docs.anthropic.com/en/docs/build-with-claude/computer-use
2. Claude Platform 官方文档 — Computer use tool（toolset 20260801、成员表、batch actions、坐标约定、迁移指南）：https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool
3. Anthropic 官方博客 — Best practices for computer and browser use with Claude（分辨率/缩放/坐标反算/诊断表/模型选择/thinking effort/无效优化实测）：https://claude.com/blog/best-practices-for-computer-and-browser-use-with-claude
4. Anthropic 官方公告 — Developing a computer use model（2024-10-22，训练过程、像素计数、OSWorld 基线）：https://www.anthropic.com/news/developing-computer-use
5. Anthropic 官方公告 — Computer use, Claude 3.5 Sonnet, and Claude 3.5 Haiku（2024-10-22，首版公开 beta）：https://www.anthropic.com/news/3-5-models-and-computer-use
6. Anthropic 官方 — Claude for Chrome 产品页：https://claude.com/claude-for-chrome
7. Claude Academy 官方教程 — Simplify your browsing experience with Claude in Chrome：https://academy.claude.com/tutorials/simplify-your-browsing-experience-with-claude-for-chrome
8. 官方参考实现（computer-use-demo，agent loop / 工具实现）：https://github.com/anthropics/claude-quickstarts/tree/main/computer-use-demo
9. AWS Bedrock 官方文档 — Computer use 工具类型/模型矩阵（佐证版本谱系与 20260801 toolset）：https://docs.aws.eu/bedrock/latest/userguide/computer-use.html
10. Claude Platform 官方文档 — Browser use tool（页面内浏览器工具，与桌面 computer use 分层）：https://platform.claude.com/docs/en/agents-and-tools/tool-use/browser-use-tool

> 备注：GitHub 仓库链接在本次调研环境内受访问限制未能逐行读取源码；官方参考实现的行为描述以官方文档与博客转述为准。本地仓库对照仅基于 `src/vision/computer-use.js`、`src/vision/coords.js` 的只读阅读，未做任何修改。
