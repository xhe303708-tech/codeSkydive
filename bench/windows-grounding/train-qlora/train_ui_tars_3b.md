# Grounding SFT on an RTX 5070 (12 GB): three paths compared

This note compares the QLoRA path shipped in this pack against the two common
open training frameworks, for a **Qwen2.5-VL-3B-Instruct** model and for the
**UI-TARS-2B-SFT** model, on a 12 GB RTX 5070.

## Models and architecture note

| Model | Architecture | Base size | Notes |
|---|---|---|---|
| `Qwen/Qwen2.5-VL-3B-Instruct` | Qwen2.5-VL | 3 B | Default for `train_grounding_qlora.py`; `Qwen2_5_VLForConditionalGeneration` processor/chat template. |
| `ByteDance/UI-TARS-2B-SFT` | **Qwen2-VL** (first generation, *not* 2.5-VL) | 2 B | Different tokenizer/processor and action-space conventions. Do not assume the 2.5-VL processor loads it; check the model card's template and action format. |

## 1. Included script (this pack) — plain HuggingFace Trainer

Zero framework magic; the plain `Trainer` + PEFT path, chosen to avoid TRL or
framework version drift.

```powershell
# dry-run validates the dataset and prints the VRAM plan (no weights downloaded)
python train_grounding_qlora.py --dataset sft.jsonl --output lora-grounding --dry-run

# real run (12 GB tuned defaults)
python train_grounding_qlora.py --dataset sft.jsonl --output lora-grounding `
  --max-pixels 602112 --batch-size 1 --grad-accum 8 --epochs 3 --lr 1e-4
```

Key knobs: 4-bit NF4 (`BitsAndBytesConfig`), LoRA r=32 / alpha=64 on attention
(`q/k/v/o_proj`) plus MLP projections (`gate/up/down_proj`); `--train-vit`
(alias `--tune-vision`) adds vision-tower projections. Gradient checkpointing,
`use_cache=False`, bf16, paged AdamW 8-bit, cosine schedule, `min_pixels`/
`max_pixels` caps on the processor. Labels mask prompt/image/pad tokens to
`-100` (`build_label_mask`) so only the assistant response supervises loss.
Adapter + processor are saved to `--output`.

## 2. ms-swift

ms-swift reads the `--layout swift` SFT records (top-level `images` list plus
`messages`). Example (adapt versions to the installed swift release):

```bash
swift sft \
  --model Qwen/Qwen2.5-VL-3B-Instruct \
  --dataset sft.jsonl \
  --train_type lora --quant_bits 4 \
  --lora_rank 32 --lora_alpha 64 --lora_dropout 0.05 \
  --batch_size 1 --gradient_accumulation_steps 8 \
  --learning_rate 1e-4 --lr_scheduler cosine \
  --max_pixels 602112 --num_train_epochs 3 \
  --output_dir lora-grounding
```

Dataset layout produced by `export-sft.mjs --layout swift`:

```json
{ "messages": [ {"role":"system","content":"..."},
  {"role":"user","content":[{"type":"image","image":"sample.png"},{"type":"text","text":"..."}]},
  {"role":"assistant","content":"<point>512 360</point>"} ],
  "images": ["sample.png"] }
```

## 3. LLaMA-Factory

LLaMA-Factory reads the `--layout llamafactory` records (`messages` only,
image carried in the user message's content parts). Register the JSONL in
`dataset_info.json`, then drive a YAML config:

```yaml
model_name_or_path: Qwen/Qwen2.5-VL-3B-Instruct
stage: sft
do_train: true
finetuning_type: lora
lora_rank: 32
lora_alpha: 64
lora_dropout: 0.05
quantization_bit: 4
quantization_method: bnb
bf16: true
per_device_train_batch_size: 1
gradient_accumulation_steps: 8
learning_rate: 1e-4
lr_scheduler_type: cosine
num_train_epochs: 3
dataset: grounding_sft
output_dir: lora-grounding
```

```bash
llamafactory-cli train train_config.yaml
```

## VRAM budget (12 GB RTX 5070)

| Item | 3 B NF4 | 7 B NF4 |
|---|---:|---:|
| Weights (NF4, ~0.55 byte/param) | ~2.0–2.5 GiB | ~4.5 GiB |
| LoRA + 8-bit optimizer states | <0.3 GiB | <0.35 GiB |
| Activations + KV (checkpointed, 602 k pixels) | ~3–5 GiB | ~4–6 GiB |
| **Estimated total** | **~8–10 GiB** | **~11–12 GiB** |

Headroom on the 3 B model is comfortable on 12 GB; a 7B QLoRA is tight on 12
GB — prefer 3B on 12 GB, 7B on 24 GB or cloud. If training OOMs: lower
`--max-pixels` (e.g. `401408` = 512·28·28), drop `--train-vit`, or reduce
batch length. The dry-run plan prints the same estimate from the chosen model
size and `--max-pixels`.

## Format notes

- `--format norm1000`: assistant `<point>x y</point>`, x/y in 0–1000 relative
  to image width/height (UI-TARS-style normalized convention).
- `--format qwen-vl`: assistant `<|box_start|>(x1,y1),(x2,y2)<|box_end|>` in
  absolute pixels (Qwen2.5-VL grounding convention).
- UI-TARS-2B-SFT may expect its own action/grounding string rather than
  `<point>`; confirm the expected target format against the model card before
  SFT, and keep the dataset in whichever convention the serving model emits.
