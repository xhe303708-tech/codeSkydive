# main-switchover.ps1 — Main-only safe switchover for the Windows overhaul.
#
# DryRun (default, no -Apply): prints the exact deployment plan and touches nothing.
#   scripts/win-overhaul/main-switchover.ps1 [-WinUiDir <dir>] [-NativeExe <exe>]
#       [-LiveAppDir <dir>] [-HealthPort 18790]
# -Apply: backs up the live app dir and helper, stops the live app/service/helper tree, deploys the
#   new WinUI publish dir and helper, starts the app and polls /health. Run only by Main in a maintenance
#   window. Never broad-kills node.exe: only exact PIDs matched to this repo are stopped.
# -Rollback <backupDir>: restore a backup produced by a previous -Apply run and restart the app.
#
# The live app may already have exited cleanly (tray Quit / exit code 0) before Main runs this script.
# In that case the live app dir is resolved from disk; -Apply still backs up what exists, skips any
# stop that has no PID, and starts a fresh app.
#
# Facts this relies on (read-only references):
#   - src/http.js:102-111 — /health is served before authorizeHttp, so the health poll needs no token.
#   - ServiceSupervisor.cs:232-252 — the app respawns its owned node service after a backoff unless the
#     supervisor is stopped/disposed. Switchover therefore stops the app first, then reaps leftovers,
#     deploys, then starts the fresh app so it spawns a clean service and helper.
#   - src/platform/win32.js:44-51 — helperCandidates order: repo build, per-user Programs, Local\native.
param(
    [string]$WinUiDir = (Join-Path $env:TEMP "osd-overhaul-build\winui-laneD"),
    [string]$NativeExe = (Join-Path $env:TEMP "osd-cargo-target\release\codeskydive-native.exe"),
    [string]$LiveAppDir = "",
    [switch]$Apply,
    [int]$HealthPort = 18790,
    [string]$Rollback = ""
)

$ErrorActionPreference = "Stop"
$repo = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$stateDir = if ($env:CODESKYDIVE_LOG_DIR) { $env:CODESKYDIVE_LOG_DIR } else { Join-Path $env:LOCALAPPDATA "codeSkydive" }
$configDir = Join-Path $env:APPDATA "codeSkydive"

function Get-LiveApp {
    $procs = Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -eq "codeSkydive" }
    $p = $procs | Select-Object -First 1
    if (-not $p) { return $null }
    $cim = Get-CimInstance Win32_Process -Filter "ProcessId=$($p.Id)" -ErrorAction SilentlyContinue
    return [pscustomobject]@{
        ProcessId = $p.Id
        ExecutablePath = if ($p.Path) { $p.Path } elseif ($cim) { $cim.ExecutablePath } else { "" }
        CommandLine = if ($cim) { $cim.CommandLine } else { "" }
    }
}

# Resolve the live app dir: explicit -LiveAppDir wins, then the running app's exe path, then an
# on-disk fallback inside this repo's app-win build tree. Returns $null only when none exists.
function Resolve-LiveAppDir($explicit, $app) {
    if (-not [string]::IsNullOrWhiteSpace($explicit)) { return $explicit }
    if ($app -and -not [string]::IsNullOrWhiteSpace($app.ExecutablePath)) { return Split-Path $app.ExecutablePath }
    $fixed = Join-Path $repo "app-win\src\codeSkydive.Win\bin\x64\Release\net10.0-windows10.0.26100.0\win-x64\codeSkydive.exe"
    if ((Test-Path $fixed) -and (Get-Item $fixed).Length -gt 0) { return Split-Path $fixed }
    $binRoot = Join-Path $repo "app-win\src\codeSkydive.Win\bin"
    if (Test-Path $binRoot) {
        $hit = Get-ChildItem $binRoot -Recurse -Filter "codeSkydive.exe" -ErrorAction SilentlyContinue |
            Where-Object { $_.Length -gt 0 } | Sort-Object LastWriteTime -Descending | Select-Object -First 1
        if ($hit) { return $hit.DirectoryName }
    }
    return $null
}

# Match only this repo's node service and helper by script path / exe path; never by bare image name.
function Get-RepoChildren($appPid) {
    $children = @()
    $procs = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue
    foreach ($p in $procs) {
        if ($p.ProcessId -eq $appPid) { continue }
        $cmd = [string]$p.CommandLine
        $exe = [string]$p.ExecutablePath
        $isService = $p.Name -eq "node.exe" -and $cmd -match "codeskydive\.js" -and $cmd -match "serve" -and $cmd.Contains($repo)
        $isHelper = $p.Name -eq "codeskydive-native.exe" -and (
            $exe.StartsWith((Join-Path $repo "native-win"), [StringComparison]::OrdinalIgnoreCase) -or
            $exe.StartsWith((Join-Path $repo "app-win"), [StringComparison]::OrdinalIgnoreCase))
        if ($isService -or $isHelper) { $children += $p }
    }
    return $children
}

function Copy-DirectoryContents($src, $dst) {
    if (-not (Test-Path $src)) { return }
    [void][System.IO.Directory]::CreateDirectory($dst)
    & robocopy.exe $src $dst /E /NFL /NDL /NJH /NJS /NP /R:1 /W:1 | Out-Null
    $rc = $LASTEXITCODE
    $global:LASTEXITCODE = 0
    if ($rc -ge 8) { throw "robocopy failed ($rc) copying $src to $dst" }
}

function Test-PeMZ($path) {
    if (-not (Test-Path $path)) { return $false }
    $fs = [IO.File]::OpenRead($path)
    try {
        $b1 = $fs.ReadByte(); $b2 = $fs.ReadByte()
        return ($b1 -eq 0x4D -and $b2 -eq 0x5A)
    } finally { $fs.Close() }
}

function Get-Sha256($path) {
    if (-not (Test-Path $path)) { return $null }
    return (Get-FileHash $path -Algorithm SHA256).Hash.ToLowerInvariant()
}

function Get-HelperTargets($liveAppDir) {
    $targets = @((Join-Path $repo "native-win\target\release\codeskydive-native.exe"))
    if ($liveAppDir) { $targets += (Join-Path $liveAppDir "codeskydive-native.exe") }
    $targets += (Join-Path $env:LOCALAPPDATA "Programs\codeSkydive\codeskydive-native.exe")
    $targets += (Join-Path $stateDir "native\codeskydive-native.exe")
    return $targets | Select-Object -Unique
}

function Wait-PortCleared($port, $timeoutSec) {
    $deadline = (Get-Date).AddSeconds($timeoutSec)
    while ((Get-Date) -lt $deadline) {
        $listening = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
        if (-not $listening) { return $true }
        Start-Sleep -Milliseconds 500
    }
    return $false
}

function Wait-Health($port, $timeoutSec) {
    $deadline = (Get-Date).AddSeconds($timeoutSec)
    while ((Get-Date) -lt $deadline) {
        try {
            $resp = Invoke-RestMethod -Uri "http://127.0.0.1:$port/health" -TimeoutSec 2
            if ($resp.name -eq "codeskydive") { return $resp }
        } catch { }
        Start-Sleep -Milliseconds 500
    }
    return $null
}

# --- Rollback mode -----------------------------------------------------------

if ($Rollback) {
    $backup = Resolve-Path $Rollback
    Write-Host "Rolling back from: $backup"
    $appBak = Join-Path $backup "app-live"
    $nativeBak = Join-Path $backup "native-live"
    $liveApp = Get-LiveApp
    $liveAppDir = Resolve-LiveAppDir $LiveAppDir $liveApp
    if ($liveApp) { Stop-Process -Id $liveApp.ProcessId -Force -ErrorAction SilentlyContinue }
    if (-not $liveAppDir) { throw "Rollback aborted: no live app dir to restore to (pass -LiveAppDir)" }
    if (Test-Path $appBak) {
        Copy-DirectoryContents $appBak $liveAppDir
    }
    if (Test-Path $nativeBak) {
        foreach ($t in (Get-HelperTargets $liveAppDir)) {
            Copy-Item (Join-Path $nativeBak "codeskydive-native.exe") $t -Force
        }
    }
    Start-Process -FilePath (Join-Path $liveAppDir "codeSkydive.exe") -WorkingDirectory $liveAppDir
    Write-Host "Rollback started. Check http://127.0.0.1:$HealthPort/health"
    exit 0
}

# --- DryRun plan -------------------------------------------------------------

$app = Get-LiveApp
$liveAppDir = Resolve-LiveAppDir $LiveAppDir $app
$children = if ($app) { Get-RepoChildren $app.ProcessId } else { @() }
$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$backupDir = Join-Path $stateDir "backups\pre-switchover-$stamp"
$healthUrl = "http://127.0.0.1:$HealthPort/health"

if ($app) {
    $appStatus = "running PID $($app.ProcessId)  $($app.ExecutablePath)"
} elseif ($liveAppDir) {
    $appStatus = "on-disk (app not currently running): $liveAppDir"
} else {
    $appStatus = "(not found on disk)"
}

Write-Host "=== codeSkydive switchover plan (DryRun, no changes made) ==="
Write-Host "Repo:            $repo"
Write-Host "Live app:        $appStatus"
Write-Host "Live app dir:    $(if ($liveAppDir) { $liveAppDir } else { "(unknown)" })"
Write-Host "Repo-owned children that would be stopped:"
if ($children.Count -eq 0) { Write-Host "  (none matched)" }
foreach ($c in $children) { Write-Host "  PID $($c.ProcessId)  $($c.Name)  $($c.CommandLine)" }

Write-Host "`nSource check:"
$srcExe = Join-Path $WinUiDir "codeSkydive.exe"
Write-Host "  WinUiDir:       $WinUiDir  exists=$(Test-Path $WinUiDir)"
Write-Host "    codeSkydive.exe: $srcExe  exists=$(Test-Path $srcExe)  MZ=$(Test-PeMZ $srcExe)  size=$(if (Test-Path $srcExe) { (Get-Item $srcExe).Length } else { 0 })"
Write-Host "  NativeExe:     $NativeExe  exists=$(Test-Path $NativeExe)  MZ=$(Test-PeMZ $NativeExe)  size=$(if (Test-Path $NativeExe) { (Get-Item $NativeExe).Length } else { 0 })"
Write-Host "    sha256: $(Get-Sha256 $NativeExe)"

Write-Host "`nBackup target:  $backupDir"
Write-Host "  app-live:        recursive copy of $(if ($liveAppDir) { $liveAppDir } else { "(none)" })"
Write-Host "  native-live:     current helper binary"
Write-Host "  config:          $configDir\config.json, $stateDir\app-settings.json, $stateDir\execution-permission.json, $stateDir\admin-control.json (if present)"

Write-Host "`nHelper target candidates (helperCandidates order, src/platform/win32.js):"
foreach ($t in (Get-HelperTargets $liveAppDir)) { Write-Host "  $t  exists=$(Test-Path $t)" }

Write-Host "`nHealth check:    $healthUrl (no bearer token; /health bypasses authorizeHttp)"
Write-Host "Rollback:        run main-switchover.ps1 -Rollback <backupDir> after an -Apply deployment"

if (-not $Apply) {
    Write-Host "`nDryRun complete: no process stopped, no file copied."
    exit 0
}

# --- Apply mode (executed only by Main, never by this lane) ------------------

if (-not (Test-Path $srcExe) -or -not (Test-Path $NativeExe)) { throw "Apply aborted: source WinUI exe or native helper missing" }
if (-not (Test-PeMZ $srcExe)) { throw "Apply aborted: codeSkydive.exe is not a PE binary" }
if (-not (Test-PeMZ $NativeExe)) { throw "Apply aborted: native helper is not a PE binary" }
if ((Get-Item $srcExe).Length -lt 20000) { throw "Apply aborted: codeSkydive.exe looks too small" }
if ((Get-Item $NativeExe).Length -lt 100000) { throw "Apply aborted: native helper looks too small" }
$freeBytes = (Get-PSDrive $env:SystemDrive.TrimEnd(":")).Free
if ($freeBytes -lt 2GB) { throw "Apply aborted: insufficient free space ($([math]::Round($freeBytes / 1GB, 2)) GB < 2 GB)" }

if (-not $liveAppDir) { throw "Apply aborted: no running codeSkydive.exe and no on-disk live app dir found (pass -LiveAppDir)" }
if (-not (Test-Path $liveAppDir)) { throw "Apply aborted: resolved live app dir does not exist: $liveAppDir" }
New-Item -ItemType Directory -Force $backupDir | Out-Null

if (Test-Path (Join-Path $liveAppDir "codeSkydive.exe")) {
    Write-Host "Backing up live app to $backupDir\app-live"
    Copy-DirectoryContents $liveAppDir (Join-Path $backupDir "app-live")
} else {
    Write-Host "Live app dir has no codeSkydive.exe; skipping app-live backup"
}
New-Item -ItemType Directory -Force (Join-Path $backupDir "native-live") | Out-Null
foreach ($t in (Get-HelperTargets $liveAppDir)) {
    if (Test-Path $t) { Copy-Item $t (Join-Path $backupDir "native-live\codeskydive-native.exe") -Force; break }
}
foreach ($f in @((Join-Path $configDir "config.json"), (Join-Path $stateDir "app-settings.json"),
    (Join-Path $stateDir "execution-permission.json"), (Join-Path $stateDir "admin-control.json"))) {
    if (Test-Path $f) { Copy-Item $f $backupDir -Force }
}

# rollback.ps1 written into the backup folder for a one-command restore.
$rollbackPs = Join-Path $backupDir "rollback.ps1"
@"
# Restore the pre-switchover backup. Generated by main-switchover.ps1.
`$liveAppDir = "$liveAppDir"
`$app = Get-CimInstance Win32_Process -Filter "Name='codeSkydive.exe'" | Select-Object -First 1
if (`$app) { Stop-Process -Id `$app.ProcessId -Force }
& robocopy.exe "$backupDir\app-live" `$liveAppDir /E /NFL /NDL /NJH /NJS /NP /R:1 /W:1 | Out-Null
Copy-Item (Join-Path "$backupDir\native-live\codeskydive-native.exe") (Join-Path "$repo" "native-win\target\release\codeskydive-native.exe") -Force -ErrorAction SilentlyContinue
Start-Process -FilePath (Join-Path `$liveAppDir "codeSkydive.exe") -WorkingDirectory `$liveAppDir
"@ | Set-Content -Encoding UTF8 $rollbackPs

Write-Host "Stopping live app/service/helper tree (only matched PIDs)"
$stopPids = @()
if ($app) { $stopPids += $app.ProcessId }
if ($children) { $stopPids += ($children | ForEach-Object { $_.ProcessId }) }
$stopPids = $stopPids | Where-Object { $_ } | Select-Object -Unique
$appProc = if ($app) { Get-Process -Id $app.ProcessId -ErrorAction SilentlyContinue } else { $null }
if ($appProc) { $null = $appProc.CloseMainWindow(); Start-Sleep -Seconds 8 }
foreach ($pidToStop in $stopPids) {
    if (Get-Process -Id $pidToStop -ErrorAction SilentlyContinue) { Stop-Process -Id $pidToStop -Force -ErrorAction SilentlyContinue }
}
if (-not (Wait-PortCleared $HealthPort 15)) { throw "Apply aborted: port $HealthPort still listening after stop" }

Write-Host "Deploying helper to existing target locations"
foreach ($t in (Get-HelperTargets $liveAppDir)) {
    $parent = Split-Path $t
    if (Test-Path $parent) { Copy-Item $NativeExe $t -Force }
}
Write-Host "Deploying WinUI publish to $liveAppDir"
Copy-DirectoryContents $WinUiDir $liveAppDir

Write-Host "Starting refreshed app"
$newProc = Start-Process -FilePath (Join-Path $liveAppDir "codeSkydive.exe") -WorkingDirectory $liveAppDir -PassThru
$health = Wait-Health $HealthPort 40
if (-not $health) {
    Write-Host "Health check timed out after 40s. Rollback: $rollbackPs"
    exit 1
}
Write-Host "Health OK: provider=$($health.provider) model=$($health.model)"
$freshChildren = @()
for ($i = 0; $i -lt 3; $i++) {
    $freshChildren = Get-RepoChildren $newProc.Id
    if ($freshChildren.Count -gt 0) { break }
    Start-Sleep -Seconds 2
}
foreach ($c in $freshChildren) { Write-Host "  new child PID $($c.ProcessId) $($c.Name)" }
Write-Host "Switchover complete. Backup: $backupDir"
