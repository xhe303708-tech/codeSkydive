# Windows grounding — SOTA contract, comparison matrix and adoption roadmap (part 2)

*Companion to `windows-grounding-and-skydive.md`. This file records the verified
lab sources and numbers from `docs/windows-overhaul-sota.md` §1, how our
architecture compares, and which mechanisms are adopted now vs deferred. No
external LLM/TTS API call was made to produce it; figures below are quoted
verbatim from the cited sources.*

## 1. Verified lab sources and measured numbers (SOTA §1)

| Source | Lab / venue | Verified findings applied |
|---|---|---|
| [UFO²: The Desktop AgentOS](https://arxiv.org/html/2504.14603v1), [MS Research](https://www.microsoft.com/en-us/research/publication/ufo2-the-desktop-agentos/), [code](https://github.com/microsoft/UFO/) | Microsoft Research, TMLR 2026 | Speculative multi-action validated per step by UIA `is_enabled`/`is_visible` cuts inference steps **up to 51.5%** with comparable SR (OSWorld-W 13.30→7.40 steps). Hybrid UIA+visual beats UIA-only or vision-only (WAA o1 SR 27.9% vs 25.3% UIA / 20.8% OmniParser; CRR up to 25%); overlap merge discards 27.9–56.7% redundant visual boxes. 4-state FSM `CONTINUE/PENDING/FINISH/FAIL`. |
| [Fara-7B](https://arxiv.org/abs/2511.19663), [HTML](https://arxiv.org/html/2511.19663v1/), [HF](https://huggingface.co/microsoft/fara-7b) | Microsoft Research AI Frontiers, 2025-11, MIT | Pixel-in/action-out CUA on Qwen2.5-VL; context keeps only **N=3 most recent screenshots**, keeps all text thoughts/actions; `Memorize` action prevents cross-screen forgetting; Orchestrator ledger (`is_at_critical_point`, `last_action_successful`, `is_in_loop`, `next_steps`) catches hallucinated success and loops; FaraGen verifier-filtered trajectories (~$1/task, 145K trajectories). |
| [Fara-1.5](https://arxiv.org/html/2606.20785v1) | Microsoft Research, 2026 | Solver distillation into target environments lifts 7–9B model average score **18.8→71.8** (near GPT-5.4 teacher 79.4) — evidence for training a small local CUA on curated verified solver runs. |
| [Computer use guide](https://developers.openai.com/api/docs/guides/tools-computer-use) | OpenAI official API docs | `computer_call.actions[]` ordered batch (`click/double_click/drag/move/scroll/keypress/type/wait/screenshot`); `computer_call_output` uses `output:{type:"computer_screenshot",image_url:"data:image/png;base64,...",detail:"original"}` + `previous_response_id`. Keep environment alive. Screen text is **untrusted** (cannot grant permission). Typing sensitive info into forms counts as data transmission. |
| [Developing a computer use model](https://www.anthropic.com/news/developing-computer-use) & [tool notes](https://simonwillison.net/2024/oct/22/computer-use/) | Anthropic | Model counts pixels; pre-downscale to the model's trained range (XGA 1024×768 / WXGA 1280×800 class) yourself rather than letting the server resize; click the **center** of icons/buttons not edges; if a click fails after waiting, adjust cursor position; start apps by clicking desktop icons in pure-GUI mode. |
| [Qwen2.5-VL Technical Report](https://arxiv.org/abs/2502.13923), [blog](https://qwenlm.github.io/blog/qwen2.5-vl/) | Alibaba Qwen Team | Uses **absolute pixel coordinates of the input image** (relative coords lose scale); ViT patch 14 + merge 2 → align input width/height to **multiples of 28** to avoid fractional-patch blur; window attention reduces ViT cost. |
| [OmniParser](https://arxiv.org/abs/2408.00203), [OmniParser V2](https://www.microsoft.com/en-us/research/articles/omniparser-v2-turning-any-llm-into-a-computer-use-agent/) | Microsoft Research | Parsed interactive icons + retrieval raised GPT-4o ScreenSpot-Pro **0.8%→39.6%**; V2 icon caption smaller input cut latency **60%**. New `icon_detect_v3` (YOLOv9-E TorchScript) + `icon_caption` are **MIT licensed** (original `icon_detect` YOLOv8 is AGPL — never use). |
| [ShowUI (CVPR 2025)](https://arxiv.org/abs/2411.17465) | NUS Show Lab | UI-guided token selection cuts **33% visual tokens, 1.4× faster**; 2B model 75.1% ScreenSpot with 256K curated samples; interactive elements (buttons) are far more valuable than static OCR text (~40% of web boxes); rebalance skewed action/data types by resampling. |
| [OpenCUA (NeurIPS 2025)](https://papers.neurips.cc/paper_files/paper/2025/file/cc7ae529e945226b0d52ea4ac478c4f3-Paper-Conference.pdf), [AgentNet](https://opencua.xlang.ai) | XLANG / OSU et al. | Raw state-action SFT plateaus as data scales; **reflective long CoT** (plan + memory + error recovery inner monologue) + multi-image history + diverse mixture drives gains (45.0% OSWorld-Verified, 60.8% ScreenSpot-Pro). Human demo recorder + action discretization converts raw events into state-action pairs. |
| [Agent S3 & Behavior Best-of-N](https://arxiv.org/html/2510.02250v1) | UCSD / OSU scale-CUA line | Flat single-level policy + online replan (no rigid manager/subgoal hierarchy) beats Agent S2 hierarchical: OSWorld 62.6% vs 48.8% (**+13.8% SR, −52.3% LLM calls, −62.4% completion time**). Behavior narratives (concise action-effect facts from before/after screenshots) beat raw-screenshot judging and are ~5× cheaper. |
| [AOI: Agent-Computer Observation Interfaces](https://arxiv.org/pdf/2606.29472v1) | Observation-interface study | Rich observation (keyframes/history/DOM list) helps transient/video/audio tasks but **hurts latency-bound game tasks** — adapt the observation profile per task type. |
| [FocusUI](https://arxiv.org/html/2601.03928), [ScreenParse](https://arxiv.org/html/2602.14276v1) | Token selection / dense parsing studies | Generic token pruning (FastV/HiPrune/Vision-Zip) destroys ScreenSpot-Pro accuracy; never drop positional tokens blindly. Dense full-screen element-box supervision beats sparse single-point labels alone. |

## 2. Architecture comparison matrix

| System | Coordinate convention | Observation | Training data | Action space | Notes |
|---|---|---|---|---|---|
| OpenAI Skydive (upstream) | Server-side; live video feed | Continuous video + voice stream | Hosted, not public | Hosted computer tool | 17×/26× vendor-reported speed vs base ChatGPT computer use; user takeover priority. |
| OpenAI Computer Use API | Pixels on the sent screenshot | Screenshot per turn | Hosted | Ordered action batch | `previous_response_id`; screenshot as base64 data URL; screen text untrusted. |
| Claude Computer Use | Pixels; pre-downscale to XGA/WXGA class | Screenshot per turn | Hosted | Click center, adjust on failure | Recommends pure-GUI app launch from desktop icons. |
| Microsoft UFO² + Fara-7B | Absolute pixels on the input image | **N=3** screenshots kept; all thoughts/actions retained | FaraGen verifier-filtered (~$1/task, 145K) | Ledger + `Memorize`; speculative multi-action with UIA pre-validation | 4-state FSM; hybrid UIA+visual grounding; MIT base weights. |
| UI-TARS (2B) | Unified action modeling | Screenshot per turn | Iterative reflective online traces on hundreds of VMs | Native GUI action space | OSWorld 24.6/22.7 vs Claude 22.0/14.9; System-2 reasoning. |
| Qwen2.5-VL | Absolute pixels; 28-aligned patches | Screenshot/history | General VLM, fine-tuned per task | Token/action output | ViT patch 14 + merge 2; window attention; our base for the 3B QLoRA pack. |
| **codeSkydive (this bench)** | Both `pixels` and `norm1000`; exact ratio via tokenInfo | N=3 window planned (Lane 4); precision/board/watch profiles | Local synthetic + read-only live + corrective misses + human demos | Batch click/type/key/scroll/drag; plain point and reflective CoT targets | 28-aligned resize; clean-canvas labels; label masking; local MIT icon detector optional. |

## 3. Adopted now

| Mechanism | Source | Where it lives in this lane |
|---|---|---|
| Interactive-first balance (~3:1 interactive:text, click share ≤55%) | ShowUI | `balance.mjs`, exporter `--balance` |
| Dense full-screen box supervision | ScreenParse | `reflective.mjs` `buildDenseSamples`, exporter `--dense` / `--dense-mix` |
| Reflective inner monologue with miss-recovery | OpenCUA | `reflective.mjs` `buildReflectiveContent`, exporter `--reflective` / `--reflective-mix` |
| Clean-canvas labels (no ruler-pad offset leak) | Anthropic / Fara | `export-sft.mjs` `normalizeClean`, `--keep-som` opt-in |
| Prompt/image/pad token label masking (`labels=-100`) | QLoRA SFT practice | `train_grounding_qlora.py` `build_label_mask` |
| 28-multiple image alignment | Qwen2.5-VL | `resize28.mjs` `roundTo28` / `smartResize28` |
| Corrective SFT from benchmark misses | OpenCUA error recovery | `import-misses.mjs`, exporter `--misses` |
| Human demo recorder + event discretization | OpenCUA | `record-demo.mjs`, exporter `--from-demo` |
| Local MIT icon detector (optional, zero-latency default off) | OmniParser V2 | `tools/setup-icon-detect.ps1`, `tools/infer_icons.py` |
| N=3 screenshot window, `Memorize`, success/loop ledger | Fara-7B | Lane 4 agent loop (documented here for parity) |

## 4. Deferred / roadmap

| Mechanism | Source | Status |
|---|---|---|
| PiP virtual desktop, RDP-loopback isolation, cloud-desktop isolation | UFO² / roadmap | Not implemented this round; physical-mouse benches stay on the current desktop. |
| Multi-rollout Behavior Best-of-N (full N=10) | Agent S3 bBoN | Deferred; the bench exposes before/after steps and narratives for future bBoN scoring. |
| Native icon captioner (`icon_caption`) | OmniParser V2 | Deferred; detector boxes merge with UIA/OCR marks at IoU ≥0.5; captioner runs only if installed later. |
| 7B QLoRA on 12 GB | Fara-7B / Qwen 7B | Tight on RTX 5070 12 GB; recommend 3B on 12 GB, 7B on 24 GB or full-parameter cloud. |
| Local OpenAI-compatible Fara serving | Fara-7B (MIT) | Roadmap: vLLM on Linux/WSL2, or llama.cpp CUDA 12.8+ build for Blackwell `sm_120`. Driver/CUDA 12.8+ required; WSL2 CUDA is not assumed to work without checking. |
| Generic token pruning for speed | FocusUI warning | Not adopted: pruning positional tokens destroys ScreenSpot-Pro accuracy; token budget is left to the model. |

## 5. Local serving notes

- **Base model recommendation (12 GB):** `Qwen/Qwen2.5-VL-3B-Instruct`, 4-bit NF4 QLoRA, gradient checkpointing, seq len 2048–3072, batch 1 × grad accum 8, LoRA r=32 / alpha=64 on attention + MLP projections, vision tower frozen by default (`--train-vit` to unfreeze). The 3B NF4 plan estimates ~6.5 GB at 602k pixels, fitting 12 GB comfortably.
- **7B note:** Fara-7B / Qwen 7B Q4 QLoRA is ~11–12 GB on 12 GB — tight; use a 24 GB card or full-parameter cloud for 7B.
- **Compatible serving:** `microsoft/fara-7b` (MIT) can be served behind an OpenAI-compatible server (vLLM on Linux/WSL2, or a llama.cpp CUDA 12.8+ build for Blackwell `sm_120`). Our `pixels` convention, N=3 screenshot window and `memorize` action already match Fara's inference formulation. Confirm CUDA/driver support before relying on WSL2 GPU acceleration.
- **Training frameworks:** the plain HuggingFace Trainer path ships in this pack; ms-swift and LLaMA-Factory layouts are emitted by `export-sft.mjs`. TRL `SFTTrainer` `assistant_only_loss` or a custom collator can supply the same label masking as `build_label_mask`; the dry-run asserts the mask logic without torch.
