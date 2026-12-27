# Download setup for the MIT icon_detect_v3 TorchScript icon detector.
#
# ONLY the Microsoft OmniParser-v2.0 `icon_detect_v3` weights (MIT licensed) are
# fetched. The original AGPL `icon_detect` YOLOv8 weights are never referenced
# or downloaded.
#
# Default (no switch): prints help and target path, downloads nothing.
#   .\setup-icon-detect.ps1 -Help
#   .\setup-icon-detect.ps1 -Download   # downloads model.pt only when explicit
#
# Inference interface (consumed by Lane 5 `src/vision/icon-detect.js`):
#   python tools/infer_icons.py --model <model.pt> --image <frame.png>
#   -> stdout JSON array: [{x,y,width,height,score}, ...] in original pixels.

[CmdletBinding()]
param(
  [switch]$Download,
  [switch]$Help
)

$ErrorActionPreference = "Stop"
$TargetDir = Join-Path $env:LOCALAPPDATA "codeSkydive\vision\icon-detect-v3"
$ModelUrl = "https://huggingface.co/microsoft/OmniParser-v2.0/resolve/main/icon_detect_v3/model.pt"
$ModelPath = Join-Path $TargetDir "model.pt"

if ($Help -or -not $Download) {
  Write-Host "Icon detector setup (MIT icon_detect_v3 TorchScript)."
  Write-Host "Weights target: $ModelPath"
  Write-Host "Model source  : $ModelUrl"
  Write-Host ""
  Write-Host "Run with -Download to fetch the weights. Without -Download nothing is downloaded."
  Write-Host "Inference: python tools/infer_icons.py --model `"$ModelPath`" --image <frame.png>"
  exit 0
}

New-Item -ItemType Directory -Force -Path $TargetDir | Out-Null
if (Test-Path $ModelPath) {
  Write-Host "Weights already present: $ModelPath"
  exit 0
}
Write-Host "Downloading $ModelUrl"
Invoke-WebRequest -Uri $ModelUrl -OutFile $ModelPath
Write-Host "Done: $ModelPath"
Write-Host "Verify: python tools/infer_icons.py --model `"$ModelPath`" --image <frame.png>"
