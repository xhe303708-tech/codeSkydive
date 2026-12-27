# Windows grounding: dataset, benchmark, SFT export and QLoRA pack — research and experiment report

*Lane 9 deliverable. All scripts live under `bench/windows-grounding/`. This report
is English (public open-source project). No external LLM/TTS API call was made to
produce it; the offline numbers below are measured locally on the synthetic
generator.*

## 1. Purpose and scope

The Windows overhaul needs a grounding layer that can (a) produce measurable
ground-truth targets offline, (b) score a predictor's click point against a
target box, (c) export training data for a vision-LM SFT run, and (d) package a
12 GB QLoRA recipe that does not require a GPU or weights at validation time.
This report collects the verified external landscape (OpenAI Skydive, open
community projects, academic grounding and agent benchmarks), records the
local machine root-cause evidence already gathered for the overhaul, and reports
the offline synthetic benchmark numbers produced by this bench.

The shipped pipeline:

| Stage | Script | Output |
|---|---|---|
| Synthetic target generation | `bench/windows-grounding/synthetic-targets.mjs` | PNGs + ScreenSpot `annotations.jsonl` |
| Read-only live collector | `bench/windows-grounding/collect-live.mjs` | Captured frames + annotations (Coordinator-run only) |
| Evaluation | `bench/windows-grounding/eval-grounding.mjs` | Accuracy / pixel / normalized-error report (JSON + Markdown) |
| SFT export | `bench/windows-grounding/export-sft.mjs` | ms-swift / LLaMA-Factory messages JSONL |
| QLoRA training | `bench/windows-grounding/train-qlora/` | 4-bit NF4 LoRA adapter, dry-run safe |
| Offline self-test | `bench/windows-grounding/test-bench.mjs` | Oracle 100% / far-offset 0% assertions |

## 2. OpenAI Skydive — verified public sources

### 2.1 Product announcement (`openai.com/index/meet-skydive`)

Fetched 2026-12-25. The blog describes Skydive as a desktop interface that turns
speech or text into actions on the real desktop, with these vendor-reported
figures:

- **Response time:** 17× faster on the Default tier and 26× faster on the
  Fastest tier than the same model (GPT-6.1 Terra) with existing ChatGPT
  computer use (Fast tier). These are vendor numbers, not independently
  reproduced here.
- **OSWorld 2.1:** tasks take about 2 minutes per task versus 11 minutes
  before; accuracy is described as similar to the base model; the reported
  median human time is 1.6 hours per task.
- **Continuity:** the model receives a live video feed of the desktop (not
  one-shot screenshots between actions), and voice arrives as a stream of
  audio tokens; images, video and audio are not retained.
- **Safety:** safeguards can block or stop an action before it happens; the
  cursor speed is adjustable; user inputs are prioritized over agent inputs so
  the user can take over at any time; the app pauses for review before certain
  risky actions (e.g. sending a message, deleting files).
- Availability note on the page: an update dated 2026-12-18 states Skydive is
  now available in the ChatGPT desktop app for Windows.

### 2.2 Help center (`help.openai.com/.../20001745-using-skydive-on-mac-and-windows`)

Fetched 2026-12-25. Verified operational facts:

- Permissions: Screen Recording so the app can see the screen; a separate
  Accessibility (Device Control / Data Access) grant before it can click and
  type; microphone access optional for voice.
- Control: **Stop** ends the current task without closing Skydive; moving the
  mouse or typing can pause Skydive, and it may resume once the user stops
  moving; on Mac, pressing **Esc twice within 1 second** stops a task.
- The Windows flow runs from the ChatGPT app sidebar; settings live in the
  Skydive taskbar menu.

### 2.3 Computer-use API guide (`developers.openai.com/api/docs/guides/tools-computer-use`)

Fetched 2026-12-25. Verified:

- The Responses computer tool is exposed through `ComputerToolset`; browser text
  and tab operations go through a separate `BrowserToolset`.
- A `before_action` callback (Python `before_action`, JS `beforeAction`) runs
  before each dispatched action. The guide explicitly notes the page may have
  changed after approval, so the driver **re-binds the click against current
  state** before acting — this is the reference pattern for re-grounding an
  action against a fresh frame rather than trusting a stale target.
- The reference harness runs in an isolated browser/desktop environment and
  caps the number of Responses requests.

## 3. Open-source and community projects

URLs fetched 2026-12-25; status recorded as observed.

| Project | URL | Verified status and design notes |
|---|---|---|
| SlimSkydive | `https://raw.githubusercontent.com/Mosi-AI/SlimSkydive/main/ARCHITECTURE.md` | Reachable. macOS-oriented open co-pilot. Verified features: 30 fps `SCStream` gated by a local **32×18 luma signature** (`<0.05 ms`) that ignores clock ticks and cursor blink; AX semantic tree traversal prioritizing menus, sheets, popovers and web/scroll areas; Z-order occlusion filtering; hard stripping of `AXSecureTextField` (password) text and zero-width watermarks; Tier-1 Set-of-Mark `#ID` anchors, Tier-2 unified **0..1000 normalized coordinates with edge rulers**, and a magenta **⊕ crosshair** marking the previous action's landing point for visual proprioception. |
| SlimSkydive research notes | `https://raw.githubusercontent.com/Mosi-AI/SlimSkydive/main/docs/RESEARCH.md` | Reachable. Links the Meet Skydive blog and help center; records local recomputed speed baselines from other open projects and cautions against turning speed ratios into absolute latency numbers. |
| MiniSkydive | `https://raw.githubusercontent.com/MiG-NJU/MiniSkydive/main/README.md` | Reachable. "You Speak, I Act" Skydive-style desktop agent, macOS 14+ (Apple Silicon), Apache-2.0, MCP server plugin. Streams voice and screen, acts before the user finishes speaking, interrupts on stop; has a fast action mode and a planning mode that checks whether the task succeeded, recalls past screens, and runs shell tools while frames keep recording. |
| open-skydive (Valen-Team) | `https://raw.githubusercontent.com/Valen-Team/open-skydive/main/README.md` | Reachable. Cross-platform (macOS, Windows x64, Linux X11), Node 22.12+ / Electron, local ASR and local OCR for menu lookup; each click is reviewed by the user; desktop control on macOS/Windows described as experimental. |
| SkydiveKit | `https://raw.githubusercontent.com/weishuyue/SkydiveKit/main/README.md` | Reachable. DeepSeek Harness (DSH) plugin on macOS, Mac runtime adapted from OpenSky under MIT; local Mandarin recognition, cross-window control, goal tracker that retains the original instruction and pauses if progress stalls. Explicitly notes it uses individual screenshots to approximate live video, with a remaining gap in visual continuity and response time. |

**Excluded citation.** The plan briefing designated arXiv `2612.36607` as
returning 404 / unverified, and this report does **not** cite it or rely on any
number from it.

## 4. Academic grounding and agent benchmarks

All arXiv abstracts fetched 2026-12-25; headline figures below are quoted from
the fetched abstracts.

| Work | URL | Verified headline numbers and scope |
|---|---|---|
| UI-TARS | `https://arxiv.org/abs/2501.12326` | End-to-end native GUI agent (screenshot in, mouse/keyboard out). OSWorld: **24.6 with 50 steps** and **22.7 with 15 steps**, versus **Claude 22.0 / 14.9**; AndroidWorld 46.6 vs GPT-4o 34.5. Innovations: unified action modeling across platforms, System-2 reasoning (task decomposition, reflection, milestone recognition), iterative training with reflective online traces collected on hundreds of VMs. |
| OS-Atlas | `https://arxiv.org/abs/2410.23218` | Foundation GUI action model. Open-source toolkit that synthesizes grounding data across **Windows, Linux, macOS, Android and the web**; releases the largest open cross-platform grounding corpus to date, **over 13 million GUI elements**. |
| UGround | `https://arxiv.org/abs/2410.05243` | Universal visual grounding for GUI agents, visual-only (no HTML/AX tree input). Dataset: **10M GUI elements over 1.3M screenshots**; trained with a web-synthetic recipe and a slight LLaVA adaptation. Accepted to **ICLR 2025 (Oral)**; outperforms prior GUI grounding models by **up to 20% absolute**; agents using UGround beat SOTA agents despite the extra text input those agents use. |
| ScreenSpot-Pro | `https://arxiv.org/abs/2504.07981` | High-resolution professional grounding benchmark: 23 applications across five industries and three OSes, expert-annotated authentic screenshots. Existing models perform poorly: **best single model 18.9%**. Reducing the search area helps; **ScreenSeekeR** cascades a planner-guided visual search and reaches **48.1% without additional training**. |
| WindowsAgentArena | `https://arxiv.org/abs/2409.08264` | Reproducible Windows-only environment adapted from OSWorld; **150+ diverse Windows tasks** across planning, screen understanding and tool use; scalable in Azure. The bundled Navi agent reaches **19.5%** success versus **74.5%** for an unassisted human. |

Takeaway for this bench: public grounding datasets are dominated by mobile/web and
generic desktop; Windows-specific annotated targets are thin, which motivates the
local synthetic generator and the read-only live collector. The ScreenSpot-Pro
result (18.9% best single model; 48.1% only with search-region pruning) shows
coarse-to-fine localization matters, and the WindowsAgentArena gap (19.5% vs
74.5% human) sets realistic expectations: verified, honest loops beat claims of
autonomous completion.

## 5. Local machine root-cause evidence

These facts come from plan section 3 and read-only inspection of the local state
on 2026-12-25. No configuration was changed.

### 5.1 DPI is not the main local culprit

`HKCU\Control Panel\Desktop\LogPixels` reads **96**, i.e. 100% display scaling.
The coordinate problems observed on this machine are therefore not explained by
a scaled-DPI mismatch; the generator still records a `dpi_scale` field (1.0 /
1.25 / 1.5) so synthetic data can exercise scaling variants later.

### 5.2 Integrity levels and UIPI

Per plan section 3: Explorer and the Edge main window run at High integrity
(`0x3000`), while `codeSkydive.exe`, the Node service and
`codeskydive-native.exe` run at Medium (`0x2000`). Windows User Interface
Privilege Isolation blocks Medium -> High input injection, which explains why
elevated apps cannot be driven from this helper. The helper is started by plain
`spawn` and inherits Medium; a manual UAC-elevated helper is a separate,
user-approved toggle, never silently auto-elevated.

### 5.3 UIA `0x80004005` concurrency / apartment evidence

`%LOCALAPPDATA%\codeSkydive\native.log` (91 lines) contains **78 occurrences**
of `UIA: win32 0x80004005: 未指定的错误`, clustered in one burst under a single
worker pid. Plan section 3 traces this to a race around first COM/UIA activation
across the worker pool: classic causes are `CoInitializeEx` apartment mismatch and
calling a UIA COM pointer created on one thread from another. The planned
fixes are a global one-time init lock, per-thread UIA instances with lazy retry
on `0x80004005`, and never permanently poisoning the cached UIA client.

### 5.4 Coordinate convention contradiction

Per plan section 3, the configured convention is `norm1000`, but the loop
passes `norm: false` derived from the `norm1000yx` check, so the click tool
describes "window screenshot pixels" while the locate tool asks for 0–1000.
`Shots` has no `norm1` case, `toFrame` ignores nested `steps`, and the
mutable global `lastSize(app)` is used instead of the exact frame size;
`norm1000yx` also swaps axes. The evaluator in this bench accepts both pixel and
`norm1000` prediction spaces (`--pred-space`) so either convention can be
scored against the same ground truth.

### 5.5 Blind 66-click trace — measured recomputation

Trace:
`%LOCALAPPDATA%\codeSkydive\traces\2026-12-25\035517-33bfcceb-acd1-40a2-b117-0abcdf324c91.jsonl`

Read-only parse of the 318 JSONL lines:

| Measure | Value |
|---|---|
| Final record | `ok:false`, `done:false`, status "not verified" |
| Model turns | 22 |
| Tool calls (final record `tool_calls`) | 66 |
| Wall-clock duration | 71.751 s |
| Model requests (usage) | 24 |
| Parser tool events | 136 (8 `observe`, 128 `click`) |
| Recorded atomic step events | 64 |
| `ok: clicked` notes treated as success | 64 |
| Unique target labels | 13 (清除条目, 七, 九, 乘以, 六, 零, 除以, 三, 二, 八, 等于, 清除, 减) |
| `state_ms` total across tools | 432 |
| `image_ms` total across tools | 162 |
| Last verdict | Calculator still shows "0"; target expression and result missing |

Interpretation: the run queued duplicate click calls into blind promise chains
(`skipState` paths), and every `ok: clicked` note was counted as success
without a visual-change verification. The gap distribution is bimodal: short
inter-call gaps within a turn and long wait gaps between turns; the mean
inter-tool gap is 496 ms, min 0 ms, max 8498 ms. This matches the plan's
futility diagnosis: repeated clicks on a small button group with no task
progress, no pixel-change confirmation, and no circuit breaker.

## 6. Offline synthetic benchmark (measured locally)

Run: `node bench/windows-grounding/synthetic-targets.mjs` to 120 samples (seed
100), scored with `eval-grounding.mjs`. This is an **offline synthetic sanity
check only** — no model, no VQA, no API call. Predictors:

- **Oracle:** returns the ground-truth point.
- **Center:** returns the image center.
- **Random:** uniform random point in screen bounds (seeded).
- **Far:** returns the mirror of the ground-truth point across the screen center.

| Predictor | Accuracy | Mean pixel error | Mean normalized error |
|---|---:|---:|---:|
| Oracle | 1.000 | 0 | 0.0000 |
| Center heuristic | 0.0083 (1/120) | 615 | 0.2854 |
| Random | 0.0083 (1/120) | 798 | 0.3738 |
| Far-offset | 0.000 | 1231 | 0.5709 |

Composition of the 120 samples: by group — text 53, button 29, menu 14, icon 14,
toolbar 10; by language — zh 70, en 50; by resolution — 1280×720 50,
1920×1080 35, 2560×1440 35.

Breakdowns for the center heuristic (the closest to a blind non-grounding guess):
text group 1.9%, button/menu/icon/toolbar 0%; zh 1.4%, en 0%; 1280×720 2.0%,
the two higher resolutions 0%. The near-zero baseline confirms the metric is
discriminative: an actual grounding model that localizes elements should score
far above these heuristics, and the oracle bound of 100% is reachable when the
point lands in the target box.

These numbers must **not** be quoted as model performance. They validate the
generator, annotation schema and evaluator end to end; real model scores require
the Coordinator's bounded API eval or a local QLoRA-trained adapter.

## 7. Mapping evidence gaps to this bench

- **Windows-specific targets are scarce** (OS-Atlas covers Windows but its corpus
  is not public per target class; WindowsAgentArena is task-level, not
  element-level). The synthetic generator covers four generic desktop scenes
  (calculator, settings, browser, editor) across three resolutions, two themes
  and two languages.
- **High-resolution small targets are hard** (ScreenSpot-Pro 18.9%). The
  generator emits tiny 12–24 px icons, adjacent similar-label distractors and
  dense menu bars so the evaluator can separate icon/text/menu/toolbar groups.
- **Re-grounding before acting** matters (OpenAI computer-use `before_action`;
  ScreenSeekeR search pruning). The live collector is read-only and the
  evaluator exposes a `locateFn` adapter so a cascade coarse-to-fine locator
  can be scored without hardcoding any external model.
- **Verification beats "ok" counting** (WindowsAgentArena 19.5% vs 74.5%
  human; the 66-click trace). The bench records point error and box hit per
  sample so a verification loop can be measured against a held-out set.

## 8. Verification appendix

| Source | Fetch | What was verified |
|---|---|---|
| `https://openai.com/index/meet-skydive/` | 200 | 17×/26× speed ratios, OSWorld 2.1 2-min vs 11-min task time, 1.6 h human median, live video/audio stream, user takeover priority |
| `https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows` | 200 | Screen Recording / Accessibility grants, Stop, mouse/typing pause, Esc-twice stop on Mac |
| `https://developers.openai.com/api/docs/guides/tools-computer-use` | 200 | `ComputerToolset` / `BrowserToolset`, `before_action` re-check against current state, capped request harness |
| `https://raw.githubusercontent.com/Mosi-AI/SlimSkydive/main/ARCHITECTURE.md` | 200 | 32×18 luma gate, SoM #ID, 0..1000 rulers, ⊕ crosshair, SecureTextField stripping |
| `https://raw.githubusercontent.com/Mosi-AI/SlimSkydive/main/docs/RESEARCH.md` | 200 | Research notes and source links; local recomputation cautions |
| `https://raw.githubusercontent.com/MiG-NJU/MiniSkydive/main/README.md` | 200 | macOS 14+ Apache-2.0 streaming agent; fast/planning modes; MCP plugin |
| `https://raw.githubusercontent.com/Valen-Team/open-skydive/main/README.md` | 200 | Cross-platform Node/Electron agent; local ASR/OCR; per-click review |
| `https://raw.githubusercontent.com/weishuyue/SkydiveKit/main/README.md` | 200 | DeepSeek/DSH Mac plugin; local Mandarin; goal tracker; screenshot-vs-video caveat |
| `https://arxiv.org/abs/2501.12326` | 200 | OSWorld 24.6/22.7 vs Claude 22.0/14.9; unified action space; System-2; reflective trace tuning |
| `https://arxiv.org/abs/2410.23218` | 200 | 13M+ cross-platform elements incl. Windows |
| `https://arxiv.org/abs/2410.05243` | 200 | 10M elements / 1.3M screenshots; ICLR 2025 Oral; up to 20% absolute gain |
| `https://arxiv.org/abs/2504.07981` | 200 | Best single model 18.9%; ScreenSeekeR 48.1% without training |
| `https://arxiv.org/abs/2409.08264` | 200 | 150+ Windows tasks; Navi 19.5% vs human 74.5% |
| arXiv `2612.36607` | **Excluded** | Designated unverified in the overhaul plan; not cited, no numbers relied upon |

Vendor-reported figures (OpenAI speed ratios) are reproduced as stated in the
source and were not independently reproduced. Academic numbers are quoted from
the fetched arXiv abstracts.

## 9. SOTA adoption summary

The full verified lab table (UFO², Fara-7B/Fara-1.5, OpenAI, Anthropic,
Qwen2.5-VL, OmniParser, ShowUI, OpenCUA, Agent S3, AOI, FocusUI/ScreenParse),
the architecture comparison matrix and the adopted-now vs deferred roadmap are
in **[`windows-grounding-and-skydive-part2.md`](windows-grounding-and-skydive-part2.md)**.

Adopted in this lane: interactive-first 3:1 balancing (ShowUI), dense box
supervision (ScreenParse), reflective OpenCUA-style CoT, clean-canvas labels
without ruler-pad offset, prompt/image/pad label masking, 28-multiple resize,
corrective miss SFT, human-demo recorder with event discretization, and an
optional local MIT icon detector. Deferred: PiP/RDP virtual-desktop isolation,
full N=10 Behavior Best-of-N rollouts, the native icon captioner, 7B QLoRA on
12 GB, and local Fara serving integration.
