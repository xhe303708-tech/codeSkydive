#!/usr/bin/env python3
"""QLoRA SFT for the Windows grounding bench (Qwen2.5-VL family).

4-bit NF4, LoRA attn+mlp (vision optional via --train-vit), gradient
checkpointing, batch 1 grad accum 8, bf16, cosine. --dry-run is pure stdlib:
validates the dataset and prints the VRAM plan, no torch/weights/downloads.

Usage:
    python train_grounding_qlora.py --dataset sft.jsonl --output lora --dry-run
"""
import argparse
import importlib.util
import json
import os
import sys


def parse_args(argv=None):
    p = argparse.ArgumentParser(description="QLoRA grounding SFT (Qwen2.5-VL family)")
    p.add_argument("--base-model", default="Qwen/Qwen2.5-VL-3B-Instruct")
    p.add_argument("--dataset", required=True, help="SFT JSONL (messages + optional images)")
    p.add_argument("--output", required=True, help="LoRA adapter output directory")
    p.add_argument("--epochs", type=float, default=3.0)
    p.add_argument("--lr", type=float, default=1e-4)
    p.add_argument("--max-pixels", type=int, default=602112,
                   help="Max image pixels fed to the vision tower (default 768*28*28 ~= 602,112)")
    p.add_argument("--min-pixels", type=int, default=3136, help="Min image pixels")
    p.add_argument("--batch-size", type=int, default=1)
    p.add_argument("--grad-accum", type=int, default=8)
    p.add_argument("--lora-r", type=int, default=32)
    p.add_argument("--lora-alpha", type=int, default=64)
    p.add_argument("--lora-dropout", type=float, default=0.05)
    p.add_argument("--train-vit", action="store_true",
                   help="Unfreeze/ LoRA the vision tower (default frozen; more VRAM)")
    p.add_argument("--tune-vision", action="store_true",
                   help="Deprecated alias for --train-vit")
    p.add_argument("--dry-run", action="store_true",
                   help="Validate config/dataset and print memory plan without loading weights")
    return p.parse_args(argv)


def infer_params_billion(model_id):
    name = model_id.lower()
    for size in ("0.5b", "1.5b", "2b", "3b", "7b", "8b", "72b"):
        if size in name:
            return float(size.rstrip("b"))
    return 3.0


def memory_plan(model_id, max_pixels, tune_vision):
    """Rough VRAM budget in GiB for a 12 GB RTX 5070."""
    params_b = infer_params_billion(model_id)
    # NF4 stores ~0.55 byte/param (4-bit + quantization overhead).
    weights_gb = round(params_b * 1e9 * 0.55 / 1024**3, 2)
    lora_opt_gb = 0.25 if not tune_vision else 0.35
    # Activations + KV grow with pixel count; checkpointing trims the backward graph.
    activations_gb = round(2.2 + max_pixels / 240000, 2)
    total = round(weights_gb + lora_opt_gb + activations_gb, 2)
    return {
        "params_billion": params_b,
        "weights_nf4_gb": weights_gb,
        "lora_optimizer_gb": lora_opt_gb,
        "activations_kv_gb": activations_gb,
        "estimated_total_gb": total,
        "fits_12gb": total <= 11.5,
    }


def build_label_mask(input_ids, prompt_len, assistant_start, image_token_ids=None, pad_id=None):
    """Label mask for causal SFT: supervise only the assistant response.

    Positions before `assistant_start` (system + user prompt), image tokens and
    pad tokens get `labels = -100`; assistant response tokens keep their ids.
    Pure Python list math: no torch required, so the dry-run can assert it.
    """
    image_set = set(image_token_ids or [])
    labels = []
    for i, tok in enumerate(input_ids):
        if i < prompt_len or i < assistant_start:
            labels.append(-100)
        elif pad_id is not None and tok == pad_id:
            labels.append(-100)
        elif tok in image_set:
            labels.append(-100)
        else:
            labels.append(tok)
    return labels


def check_label_mask():
    """Offline assertion: prompt/image/pad masked, assistant supervised."""
    ids = [1, 2, 3, 4, 5, 7, 8, 9, 0]  # 0 = pad, 4/5 = image tokens
    labels = build_label_mask(ids, prompt_len=3, assistant_start=6,
                              image_token_ids={4, 5}, pad_id=0)
    expected = [-100, -100, -100, -100, -100, -100, 8, 9, -100]
    if labels != expected:
        raise ValueError(f"label mask mismatch: {labels} != {expected}")
    return {"masked": 6, "supervised": 2}


def validate_dataset(path):
    if not os.path.isfile(path):
        raise FileNotFoundError(f"dataset not found: {path}")
    records = []
    with open(path, "r", encoding="utf-8") as fh:
        for ln, line in enumerate(fh, 1):
            line = line.strip()
            if not line:
                continue
            try:
                records.append(json.loads(line))
            except json.JSONDecodeError as e:
                raise ValueError(f"dataset line {ln} is not valid JSON: {e}")
    if not records:
        raise ValueError("dataset is empty")
    formats = {"point": 0, "box": 0}
    for i, rec in enumerate(records):
        msgs = rec.get("messages")
        if not isinstance(msgs, list) or len(msgs) < 2:
            raise ValueError(f"record {i}: expected a `messages` list with system/user/assistant")
        assistant = next((m for m in msgs if m.get("role") == "assistant"), None)
        if not assistant or not str(assistant.get("content", "")).strip():
            raise ValueError(f"record {i}: empty assistant message")
        content = str(assistant.get("content", ""))
        if "<point>" in content:
            formats["point"] += 1
        if "<|box_start|>" in content:
            formats["box"] += 1
    return {"records": len(records), "formats": formats, "sample_keys": list(records[0].keys())}


def dry_run(args):
    torch_spec = importlib.util.find_spec("torch")
    train_vit = args.train_vit or args.tune_vision
    plan = memory_plan(args.base_model, args.max_pixels, train_vit)
    dataset = validate_dataset(args.dataset)
    mask_check = check_label_mask()
    print("=== QLoRA grounding SFT dry run ===")
    print(f"base_model      : {args.base_model}")
    print(f"dataset         : {args.dataset} ({dataset['records']} records)")
    print(f"output          : {args.output}")
    print(f"epochs          : {args.epochs}")
    print(f"lr              : {args.lr}")
    print(f"max_pixels      : {args.max_pixels}")
    print(f"min_pixels      : {args.min_pixels}")
    print(f"batch_size      : {args.batch_size}")
    print(f"grad_accum      : {args.grad_accum}")
    print(f"lora_r/alpha/dropout: {args.lora_r}/{args.lora_alpha}/{args.lora_dropout}")
    print(f"train_vit       : {train_vit}")
    print(f"label mask      : prompt/image/pad = -100, assistant supervised; check {mask_check}")
    print(f"torch installed : {torch_spec is not None}")
    print("--- VRAM budget plan (12 GB RTX 5070) ---")
    for k, v in plan.items():
        print(f"{k:22s}: {v}")
    print(f"assistant formats: {dataset['formats']}")
    if not plan["fits_12gb"]:
        print("WARNING: estimated plan exceeds 11.5 GiB; reduce --max-pixels or --train-vit.", file=sys.stderr)
    print("dry-run OK: no weights loaded, no downloads.")


def train(args):
    # Lazy imports: torch/transformers/peft are only required for a real run.
    import torch
    from transformers import (
        AutoProcessor,
        Qwen2_5_VLForConditionalGeneration,
        TrainingArguments,
        Trainer,
    )
    from peft import LoraConfig, get_peft_model, prepare_model_for_kbit_training
    from transformers import BitsAndBytesConfig
    from qwen_vl_utils import process_vision_info
    from datasets import Dataset

    with open(args.dataset, "r", encoding="utf-8") as fh:
        records = [json.loads(l) for l in fh if l.strip()]
    dataset_dir = os.path.dirname(os.path.abspath(args.dataset))

    bnb_config = BitsAndBytesConfig(
        load_in_4bit=True,
        bnb_4bit_quant_type="nf4",
        bnb_4bit_compute_dtype=torch.bfloat16,
        bnb_4bit_use_double_quant=True,
    )

    processor = AutoProcessor.from_pretrained(
        args.base_model, min_pixels=args.min_pixels, max_pixels=args.max_pixels
    )
    model = Qwen2_5_VLForConditionalGeneration.from_pretrained(
        args.base_model,
        quantization_config=bnb_config,
        device_map="auto",
        torch_dtype=torch.bfloat16,
    )
    model.config.use_cache = False
    model = prepare_model_for_kbit_training(model)

    train_vit = args.train_vit or args.tune_vision
    target_modules = [
        "q_proj", "k_proj", "v_proj", "o_proj",
        "gate_proj", "up_proj", "down_proj",
    ]
    if train_vit:
        target_modules += ["qkv", "proj"]
    lora_config = LoraConfig(
        r=args.lora_r,
        lora_alpha=args.lora_alpha,
        lora_dropout=args.lora_dropout,
        target_modules=target_modules,
        task_type="CAUSAL_LM",
    )
    model = get_peft_model(model, lora_config)
    model.print_trainable_parameters()

    def resolve_image(img):
        if not os.path.isabs(img):
            img = os.path.join(dataset_dir, img)
        return img

    def encode(record):
        messages = record["messages"]
        # Resolve relative image paths inside the message parts.
        for m in messages:
            content = m.get("content")
            if isinstance(content, list):
                for part in content:
                    if part.get("type") == "image" and part.get("image"):
                        part["image"] = resolve_image(part["image"])
        image_inputs, video_inputs = process_vision_info(messages)
        full_text = processor.apply_chat_template(messages, tokenize=False, add_generation_prompt=False)
        prompt_text = processor.apply_chat_template(messages[:2], tokenize=False, add_generation_prompt=True)
        inputs = processor(
            text=[full_text], images=image_inputs, videos=video_inputs,
            padding=True, return_tensors="pt",
        )
        prompt_ids = processor(text=[prompt_text], return_tensors="pt")["input_ids"]
        pad_id = processor.tokenizer.pad_token_id or 0
        input_ids = inputs["input_ids"][0].tolist()
        labels = build_label_mask(input_ids, prompt_ids.shape[1], prompt_ids.shape[1], None, pad_id)
        inputs["labels"] = torch.tensor(labels).unsqueeze(0)
        return {k: v.squeeze(0) for k, v in inputs.items()}

    data = Dataset.from_list([encode(r) for r in records])

    def collate(batch):
        keys = batch[0].keys()
        out = {}
        for key in keys:
            tensors = [b[key] for b in batch]
            out[key] = torch.nn.utils.rnn.pad_sequence(
                tensors, batch_first=True, padding_value=processor.tokenizer.pad_token_id or 0
            )
        return out

    training_args = TrainingArguments(
        output_dir=args.output,
        per_device_train_batch_size=args.batch_size,
        gradient_accumulation_steps=args.grad_accum,
        num_train_epochs=args.epochs,
        learning_rate=args.lr,
        lr_scheduler_type="cosine",
        bf16=True,
        optim="paged_adamw_8bit",
        logging_steps=10,
        save_strategy="epoch",
        report_to=[],
        gradient_checkpointing=True,
        remove_unused_columns=False,
    )

    trainer = Trainer(model=model, args=training_args, train_dataset=data, data_collator=collate)
    trainer.train()
    model.save_pretrained(args.output)
    processor.save_pretrained(args.output)
    print(f"LoRA adapter saved to {args.output}")


def main():
    args = parse_args()
    try:
        if args.dry_run:
            dry_run(args)
        else:
            train(args)
    except FileNotFoundError as e:
        print(f"ERROR: {e}", file=sys.stderr)
        sys.exit(1)
    except ValueError as e:
        print(f"ERROR: {e}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
