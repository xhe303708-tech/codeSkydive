# QLoRA launcher for the Windows grounding bench on an RTX 5070 (12 GB).
#
# Usage:
#   .\run_qlora_5070.ps1 -Dataset ..\out\sft.jsonl -Output lora-grounding
#   .\run_qlora_5070.ps1 -Mirror -Dataset ..\out\sft.jsonl   # force HF mirror
#
# A venv at repo-root `.venv` is activated automatically when present.
param(
  [string]$Dataset = "",
  [string]$Output = "lora-grounding",
  [double]$Epochs = 3,
  [int]$MaxPixels = 602112,
  [switch]$Mirror
)

# HuggingFace endpoint. Uncomment the mirror line (or pass -Mirror) in China.
if ($Mirror) {
  $env:HF_ENDPOINT = "https://hf-mirror.com"
} elseif (-not $env:HF_ENDPOINT) {
  # $env:HF_ENDPOINT = "https://hf-mirror.com"
}

$here = $PSScriptRoot
$repoRoot = Resolve-Path (Join-Path $here "..\..")
$venvActivate = Join-Path $repoRoot ".venv\Scripts\Activate.ps1"
if (Test-Path $venvActivate) {
  & $venvActivate
}

if (-not $Dataset) {
  $Dataset = Join-Path $repoRoot "bench\windows-grounding\out\sft.jsonl"
}

$pyArgs = @(
  (Join-Path $here "train_grounding_qlora.py"),
  "--dataset", $Dataset,
  "--output", $Output,
  "--max-pixels", $MaxPixels,
  "--batch-size", 1,
  "--grad-accum", 8,
  "--epochs", $Epochs
)

python @pyArgs
