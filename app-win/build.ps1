param(
    [ValidateSet("Debug", "Release")]
    [string]$Configuration = "Release",
    [ValidateSet("x64", "ARM64")]
    [string]$Platform = "x64",
    [switch]$NoPublish,
    [switch]$Clean,
# Product version (package.json); the update check and the installer read it from the exe.
[string]$Version = ""
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$proj = Join-Path $root "src\codeSkydive.Win\codeSkydive.Win.csproj"
$outDir = Join-Path $root "build"
$rid = if ($Platform -eq "ARM64") { "win-arm64" } else { "win-x64" }
# The app version lives in the root package.json. A plain build.ps1 must not stamp the placeholder
# 0.1.0 from Directory.Build.props into the exe, or Settings shows the wrong version and the update
# check compares against the wrong one; package.ps1 passes the release version explicitly.
if (-not $Version) {
    $pkg = Get-Content (Join-Path (Split-Path -Parent $root) "package.json") -Raw | ConvertFrom-Json
    $Version = "$($pkg.version)"
}
# Assigned, not taken from an if-expression: PowerShell unrolls a one-element array into a string, and
# splatting a string passes its characters.
$versionArgs = @("-p:Version=$Version")

if ($Clean) {
    Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $outDir
    Remove-Item -Recurse -Force -ErrorAction SilentlyContinue (Join-Path $root "src\codeSkydive.Win\bin")
    Remove-Item -Recurse -Force -ErrorAction SilentlyContinue (Join-Path $root "src\codeSkydive.Win\obj")
}

Write-Host "==> Restoring codeSkydive.Win ($rid)..."
dotnet restore $proj -r $rid
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "==> Building codeSkydive.Win ($Configuration|$Platform)..."
dotnet build $proj -c $Configuration -p:Platform=$Platform --no-restore @versionArgs
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

if (-not $NoPublish) {
    Write-Host "==> Publishing self-contained to $outDir..."
    dotnet publish $proj -c $Configuration -r $rid -p:Platform=$Platform `
        -p:SelfContained=true -p:WindowsAppSDKSelfContained=true `
        --no-restore -o $outDir @versionArgs
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    # WinUI.LiquidGlass's native DLLs link the Visual C++ runtime, which a clean Windows lacks: ship it app-local
    # (Microsoft's redistributable files). Without them the app still runs and keeps the blur-only glass.
    foreach ($dll in "msvcp140.dll", "vcruntime140.dll", "vcruntime140_1.dll") {
        $src = Join-Path $env:SystemRoot "System32\$dll"
        if ($Platform -eq "x64" -and (Test-Path $src)) { Copy-Item $src $outDir -Force }
        else { Write-Warning "$dll not shipped: liquid glass needs the Visual C++ runtime on the target PC" }
    }
    Write-Host "==> Published: $(Join-Path $outDir 'codeSkydive.exe')"
}
