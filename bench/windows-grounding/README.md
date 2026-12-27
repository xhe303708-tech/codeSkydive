# Windows grounding bench: synthetic dataset, evaluator, SFT export, QLoRA pack

Offline grounding benchmark and training-data pipeline for the Windows desktop
experience. Everything here runs locally with zero external API calls. The
only live-touching script (`collect-live.mjs`) is strictly read-only and is run
by the Coordinator or an advanced user after integration — never from the
offline tests.

## Files

| Path | Purpose |
|---|---|
| `synthetic-targets.mjs` | Deterministic seeded generator: renders desktop-like UI scenes (calculator, settings, browser, editor) as PNGs with ground-truth boxes/centers, and writes a ScreenSpot-style `annotations.jsonl`. Pure Node ESM, zero npm deps. |
| `collect-live.mjs` | Read-only live UIA+OCR frame collector on an isolated named pipe. Never clicks, types, focuses, raises, or closes anything. |
| `eval-grounding.mjs` | Click-point-in-bbox evaluator: overall + by group/resolution/language accuracy, mean pixel and normalized error, Markdown + JSON reports. |
| `export-sft.mjs` | Converts annotations to UI-TARS / Qwen2.5-VL SFT JSONL (ms-swift or LLaMA-Factory layout; `norm1000` or `qwen-vl` format); balance, dense, reflective, demo and miss ingest. |
| `balance.mjs`, `reflective.mjs`, `resize28.mjs` | Interactive-first resampling, dense/reflective sample builders, 28-multiple resize + IoU helpers. |
| `record-demo.mjs` | Passive human-demo recorder: 30 Hz PowerShell tick sampler, pure `discretizeEvents`, demo manifest for `--from-demo`. |
| `tools/` | MIT `icon_detect_v3` setup script and `infer_icons.py` TorchScript helper (Lane 5 interface). |
| `test-bench.mjs`, `test-sota-sft.mjs`, `test-import-misses.mjs` | Offline self-tests: oracle/far metrics, SOTA §2.5 upgrades, miss corrective import. |
| `train-qlora/` | QLoRA training script, requirements, RTX 5070 launcher, framework comparison notes. |
| `canvas.mjs`, `png-encode.mjs`, `ui-font.mjs` | Raw RGBA canvas, standalone PNG encoder, built-in 5×7 bitmap font used by the generator. |

## 1. Offline self-test

```powershell
node bench/windows-grounding/test-bench.mjs
```

This generates 24 synthetic samples into a temp dir, verifies the evaluator
scores an oracle predictor at 100% and a far-offset predictor at 0%, writes and
reads back prediction/report JSONL, runs the SFT exporter in both formats and
layouts, and runs `train-qlora/train_grounding_qlora.py --dry-run` (skipped
gracefully if Python is not installed). Temp files are removed in `finally`.

## 2. Generate the synthetic dataset

```powershell
node bench/windows-grounding/synthetic-targets.mjs --count 100 --out bench/windows-grounding/out/synthetic --seed 42
```

- Resolutions: `1280x720`, `1920x1080`, `2560x1440`; simulated DPI scales
  `1.0`, `1.25`, `1.5` (font/padding scale factors recorded as `dpi_scale`).
- Dark and light themes; Chinese and English label pools; tiny icons; adjacent
  distractor buttons with similar labels; dense menu bars.
- `--seed` makes the run fully reproducible.

Exported functions (for Coordinator/offline evaluation without a subprocess):

```js
import { generateSyntheticSample, generateSyntheticDataset } from "./synthetic-targets.mjs";
const { annotations } = generateSyntheticDataset({ count: 60, seed: 42, outDir: null });
```

### Annotation schema (`annotations.jsonl`, one JSON object per line)

```json
{
  "id": "sample-0000-0",
  "image": "sample-sample-0000.png",
  "instruction": "Click the \"8\" button",
  "bbox": [649, 124, 1276, 178],
  "point": [963, 151],
  "screen_size": [2560, 1440],
  "platform": "windows",
  "language": "en",
  "group": "button",
  "dpi_scale": 1,
  "scene": "calculator",
  "theme": "light",
  "label": "8"
}
```

- `image` is the filename, resolved relative to the directory that holds
  `annotations.jsonl`.
- `bbox` is `[x1, y1, x2, y2]` in saved-image pixels; `point` is the integer
  pixel center.
- `group` is one of `icon`, `text`, `menu`, `toolbar`, `button`.

## 3. Evaluate predictions

```powershell
node bench/windows-grounding/eval-grounding.mjs `
  --predictions pred.jsonl --ground-truth annotations.jsonl `
  --out bench/windows-grounding/out/report --pred-space pixels
```

Prediction JSONL accepts either `{ "id": "...", "point": [x, y] }` or
`{ "id": "...", "x": x, "y": y }`. Use `--pred-space norm1000` when the model
emits 0–1000 normalized coordinates; they are scaled to pixels using
`screen_size`.

Metrics: click-point-in-bbox accuracy overall and broken down by `group`,
resolution, and language; mean Euclidean pixel error and mean normalized error
(error divided by the screen diagonal). Reports: `report.json` and `report.md`
under `--out`.

Programmatic use:

```js
import { evaluatePredictions, evaluateWithLocate } from "./eval-grounding.mjs";
const report = evaluatePredictions(predictions, groundTruth, { predSpace: "pixels" });
// Live adapter: locateFn(pngBuffer, sample) -> [x, y] or { point: [x, y] }
const live = await evaluateWithLocate({ samples, locateFn, imageDir });
```

## 4. Export SFT data

```powershell
# norm1000 (<point>x y</point>, 0–1000), ms-swift layout
node bench/windows-grounding/export-sft.mjs --input annotations.jsonl --out sft.jsonl --format norm1000

# Qwen2.5-VL absolute pixel boxes, LLaMA-Factory layout
node bench/windows-grounding/export-sft.mjs --input annotations.jsonl --out sft-qwen.jsonl --format qwen-vl --layout llamafactory

# Append corrective samples from benchmark misses (file or directory of .jsonl)
node bench/windows-grounding/export-sft.mjs --input annotations.jsonl --out sft.jsonl --misses "$env:LOCALAPPDATA/codeSkydive/overhaul-bench/2026-12-25T01-00"
```

- `--format norm1000`: assistant `<point>x y</point>` with x/y in 0–1000
  relative to image width/height (UI-TARS-style normalized convention).
- `--format qwen-vl`: assistant `<|box_start|>(x1,y1),(x2,y2)<|box_end|>` in
  absolute pixels (Qwen2.5-VL grounding convention).
- `--layout swift`: record carries top-level `images: [path]` plus `messages`.
- `--layout llamafactory`: `messages` only, image carried in the user message's
  content parts.
- `--trajectories traj.jsonl` merges extra trajectory lines; lines that already
  carry `messages` are passed through untouched.
- `--misses misses.jsonl-or-dir` ingests real benchmark mis-hit records as
  corrective samples. Each valid miss becomes `Click the "<label>" target` with
  the intended target center/bbox converted to the active format; the
  mis-clicked point is kept only as `metadata.hardNegative`, never as the
  answer. Dimensions come from `imageWidth`/`imageHeight` or the real PNG IHDR
  header (never fabricated); records with a missing PNG or undetermined size
  are skipped and counted in the CLI report's `misses.skipped`.
- `--balance` resamples to an interactive-first dataset: `interactive:text`
  ≈ `--interactive-text-ratio` (default 3:1) and the dominant `click` share is
  capped at `--click-cap` (default 0.55) by downsampling clicks; selection is
  seeded by `--seed` (default 42) for reproducibility. Samples carry
  `elementKind` (`interactive`/`text`), `targetKind` (`text-label`/`icon`/
  `input`) and `actionType`.
- `--dense` adds ScreenParse-style dense parse samples: one instruction asking
  for a JSON array of `{bbox:[x1,y1,x2,y2],label,role}` for up to 30
  non-overlapping interactive boxes, mixed at `--dense-mix` (default 0.2).
- `--reflective` emits OpenCUA-style inner-monologue targets with three
  sections: `Observation:`, `Reflection & progress:`, `Action:` JSON with
  absolute pixel coords. `--reflective-mix` (default 1) blends reflective with
  plain point samples; miss-recovery steps cite the hard-negative point and
  correct to the intended center.
- `--from-demo <dir>` reads a recorder `manifest.jsonl` produced by
  `record-demo.mjs` and converts it to SFT samples.
- `--keep-som` trains on SoM-annotated labels; by default labels are mapped to
  the clean (unannotated) screenshot. `canvasWidth`/`canvasHeight` in each
  record equal the clean PNG dimensions.

## 4b. Record human demonstrations

```powershell
# Record up to 60 s of your own hand-driven actions into a demo manifest
node bench/windows-grounding/record-demo.mjs --duration-s 60 --output bench/windows-grounding/out/demo
# Export those demonstrations as reflective SFT samples
node bench/windows-grounding/export-sft.mjs --out sft-demo.jsonl --from-demo bench/windows-grounding/out/demo --reflective
```

The recorder is local-only: no network, no app launch, no focus/pointer change.
It samples cursor, mouse buttons and keys at ~30 Hz in **one** persistent
PowerShell child process (Win32 helpers compiled once), then the pure
`discretizeEvents` function merges jitter and key repeats into clean steps.
Actions captured while a password control is focused are marked `redacted`;
sensitive values are never saved. The child process is killed in cleanup.

## 4c. Optional local icon detector (MIT weights)

```powershell
# Download weights only with the explicit -Download switch; no download otherwise
.\bench\windows-grounding\tools\setup-icon-detect.ps1 -Download
# Inference interface (Lane 5 wraps this):
python bench\windows-grounding\tools\infer_icons.py --model "$env:LOCALAPPDATA\codeSkydive\vision\icon-detect-v3\model.pt" --image frame.png
```

`infer_icons.py` prints one JSON array to stdout:
`[{"x":12,"y":30,"width":24,"height":24,"score":0.82}, ...]` in original image
pixels, after letterbox IMGSZ=1280, conf 0.05, IoU 0.45 and the exact inverse
letterbox transform. Only the MIT `icon_detect_v3` TorchScript weights are used;
the AGPL YOLOv8 `icon_detect` weights are never referenced. The detector stays
off by default and adds no latency when weights or torch are absent.

## 5. Live read-only collector (Coordinator / advanced use only)

```powershell
node bench/windows-grounding/collect-live.mjs --app Calculator --out bench/windows-grounding/out/live --count 3
```

Safety contract (do not weaken):

- Spawns its **own** temporary `codeskydive-native.exe` on an isolated pipe
  `\\.\pipe\codeskydive-collect-<pid>-<time>` via `CODESKYDIVE_NATIVE_SOCK`
  (and `--pipe`); the shared service helper on the default per-user pipe is
  never touched.
- Whitelisted ops only: `health`, `frame`, `ax`, `reset`. Every other op
  (click/type/key/scroll/focus/open/raise/resolve/element/quit/…) is rejected by
  an explicit guard. The helper's `quit` op closes a target app's windows, so
  the collector never sends it; its own child is terminated directly.
- No foreground activation, focus change, pointer move, or app launch.
  `--app <name>` is an explicit allowlist; without it the collector reads the
  current desktop/foreground frame as-is.
- Password fields are filtered client-side (`control_type`/name match,
  `isPassword` flag), in addition to the helper's own `IsPassword` filter.
- On exit/timeout the collector sends `reset`, closes the pipe, and kills only
  its own spawned child.

Output: captured PNGs plus a ScreenSpot-compatible `annotations.jsonl` in the
same schema as the synthetic data. Mark boxes are translated from rendered
content coordinates by the reply's `content_offset`; OCR word boxes are used as
a fallback when the helper returns no SoM marks.

## 6. QLoRA training on an RTX 5070 (12 GB)

### Setup

```powershell
python -m venv .venv
.venv\Scripts\Activate.ps1
pip install -r bench\windows-grounding\train-qlora\requirements.txt
```

For China networks, set `$env:HF_ENDPOINT = "https://hf-mirror.com"` before
downloading weights (the launcher's `-Mirror` flag does this too).

### Dry-run first

The dry-run validates the dataset and prints the training config and VRAM plan
**without importing torch or downloading weights**:

```powershell
python bench\windows-grounding\train-qlora\train_grounding_qlora.py --dataset sft.jsonl --output lora-grounding --dry-run
```

### Real run

```powershell
.\bench\windows-grounding\train-qlora\run_qlora_5070.ps1 -Dataset sft.jsonl -Output lora-grounding
```

Defaults: 4-bit NF4, LoRA `r=32`, `alpha=64`, dropout `0.05` on attention
projections (`q/k/v/o_proj`) plus MLP projections (`gate/up/down_proj`),
gradient checkpointing, `use_cache=False`, batch size 1, gradient accumulation
8, bf16, paged AdamW 8-bit, cosine schedule, `max_pixels=602112`. The vision
tower is frozen by default; `--train-vit` (alias `--tune-vision`) unfreezes /
LoRAs it (more VRAM). Labels are masked so only the assistant response
supervises loss: prompt, image and pad tokens get `labels=-100`
(`build_label_mask`); the dry-run asserts this mask on a tiny synthetic list.
See `train-qlora/train_ui_tars_3b.md` for ms-swift vs LLaMA-Factory vs this
script and the UI-TARS-2B-SFT architecture note.

### VRAM budget (12 GB)

| Item | 3 B NF4 | 7 B NF4 |
|---|---:|---:|
| Weights (~0.55 byte/param) | ~1.5–2.5 GiB | ~4.5 GiB |
| LoRA + 8-bit optimizer | <0.3 GiB | <0.35 GiB |
| Activations + KV (checkpointed, 602 k pixels) | ~3–5 GiB | ~4–6 GiB |
| **Estimated total** | **~8–10 GiB** | **~11–12 GiB** |

Honest note: the 3B NF4 plan fits a 12 GB RTX 5070 comfortably; a 7B Q4 QLoRA
is tight on 12 GB — recommend 3B on 12 GB, 7B on a 24 GB card or full-parameter
cloud. If training OOMs: lower `--max-pixels` (e.g. `401408` = 512·28·28),
drop `--train-vit`, or reduce batch length.

## Notes

- Generated images and datasets live under `out/` (gitignored); never commit
  large generated artifacts.
- The built-in bitmap font covers ASCII; Chinese labels render as plain controls
  whose text lives in the annotation JSONL — the benchmark keys off boxes and
  centers, not OCR.
- No real API key or external inference call is made by any script in this
  folder.
