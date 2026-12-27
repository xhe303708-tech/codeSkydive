# Builds the Windows release: the app, the native helper, a pinned Node runtime and the service, staged in the
# layout the installed app expects, then codeSkydive-Setup-<version>.exe (Inno Setup) and the same file as
# codeSkydive-Setup.exe. Every exe is signed first when signing is configured (sign.ps1); the result says so.
# Isolated staging (never wipes a running app's bin or shared cargo target when these are set):
#   .\app-win\package.ps1 -Version 0.1.1 -AppBuildDir <publish dir> -NativeExe <codeskydive-native.exe> `
#     -StageRoot <isolated stage root> -OutDir <isolated out dir>
# -StageOnly: skip the Inno Setup step. Stage the app/helper/runtime/service, resolve the better-sqlite3
# binding for the bundled Node ABI, run all staged smoke checks, write stage-manifest.json (uncompressed
# bytes, ABI, smoke results) and exit 0. Never writes windows.json or a fake compressed size (needs ISCC).
# Layout under %LOCALAPPDATA%\Programs\codeSkydive:
#   codeSkydive.exe (+ .NET and Windows App SDK files)   app-win, self-contained
#   codeskydive-native.exe                               native-win (src/platform/win32.js helperCandidates)
#   runtime\node.exe                                     ServiceSupervisor.FindNodeBinary
#   service\bin, src, skills, package.json, node_modules ServiceSupervisor.FindServiceScript
# Writes <OutDir>\windows.json: version, files, sha256 and whether they are signed.
param(
    [Parameter(Mandatory = $true)][string]$Version,
    [string]$OutDir = "",
    [string]$AppBuildDir = "",
    [string]$NativeExe = "",
    [string]$CargoTargetDir = "",
    [string]$StageRoot = "",
    [switch]$StageOnly,
    [switch]$RequireSigning
)

$ErrorActionPreference = "Stop"
# English tool output, so build logs read the same on every host language.
$env:DOTNET_CLI_UI_LANGUAGE = "en"
$env:VSLANG = "1033"
$appWin = Split-Path -Parent $MyInvocation.MyCommand.Path
$repo = Split-Path -Parent $appWin
if (-not $OutDir) { $OutDir = Join-Path $appWin "dist" }
$work = if ($StageRoot) { Join-Path $StageRoot "work" } else { Join-Path $appWin "package" }
$stage = if ($StageRoot) { Join-Path $StageRoot "stage\codeSkydive" } else { Join-Path $work "codeSkydive" }
if ($StageRoot) {
    $resolvedStageRoot = [IO.Path]::GetFullPath($StageRoot)
    if ($resolvedStageRoot.Length -lt 8 -or $resolvedStageRoot -eq [IO.Path]::GetPathRoot($resolvedStageRoot)) {
        throw "Unsafe StageRoot: $StageRoot"
    }
}
if ($StageOnly -and (-not $StageRoot -or -not $OutDir)) {
    throw "StageOnly requires explicit isolated -OutDir and -StageRoot"
}
function Test-PathInside([string]$child, [string]$parent) {
    $c = [IO.Path]::GetFullPath($child).TrimEnd('\')
    $p = [IO.Path]::GetFullPath($parent).TrimEnd('\')
    return ($c -eq $p -or $c.StartsWith($p + '\', [StringComparison]::OrdinalIgnoreCase))
}
# Isolated runs must never land inside the live app bin, the repo build work dir or the repo dist dir.
if ($StageRoot -or $StageOnly) {
    $blocked = @{
        "live app bin" = (Join-Path $appWin "src\codeSkydive.Win\bin")
        "repo app-win\package" = (Join-Path $appWin "package")
        "repo app-win\dist" = (Join-Path $appWin "dist")
    }
    foreach ($p in @($OutDir, $stage, $work)) {
        foreach ($label in $blocked.Keys) {
            if (Test-PathInside $p $blocked[$label]) { throw "Refusing to stage inside ${label}: $p" }
        }
    }
}
# Node runtime pinned by version and SHA256 (nodejs.org SHASUMS256.txt for v26.15.0, LTS).
$nodeVersion = "v26.15.0"
$nodeZip = "node-$nodeVersion-win-x64.zip"
$nodeSha = "879421a4c4fc4c77a55c8e12ac1e1dadb3c4d4a52292d89d86a853468ba97f53"

function Step($text) { Write-Host "==> $text" }
function Check-Exit($what) { if ($LASTEXITCODE -ne 0) { throw "$what failed ($LASTEXITCODE)" } }
# Quote one child-process argument for ProcessStartInfo.Arguments (safe in PS 5.1 and PS 7).
function Escape-StageArg([string]$a) {
    if ($a -match '^[A-Za-z0-9_:=\-\.\{\}/]+$') { return $a }
    return '"' + ($a -replace '\\', '\\' -replace '"', '\\"') + '"'
}
function Find-Iscc {
    if ($env:CODESKYDIVE_ISCC) { return $env:CODESKYDIVE_ISCC }
    foreach ($dir in @("$env:LOCALAPPDATA\Programs\Inno Setup 7", "$env:LOCALAPPDATA\Programs\Inno Setup 6",
                       "${env:ProgramFiles(x86)}\Inno Setup 7", "${env:ProgramFiles(x86)}\Inno Setup 6", "$env:ProgramFiles\Inno Setup 7")) {
        $p = Join-Path $dir "ISCC.exe"
        if (Test-Path $p) { return $p }
    }
    throw "Inno Setup not found: install it (innosetup-7.x.exe /CURRENTUSER) or set CODESKYDIVE_ISCC"
}
# StageOnly proves the stage, ABI and smoke gates; the installer is produced later on a host with ISCC.
$iscc = $null
if (-not $StageOnly) { $iscc = Find-Iscc }
# Do not let a non-zero exit from the -Check probe throw as a PS7 native-command preference error.
$PSNativeCommandUseErrorActionPreference = $false
& (Join-Path $appWin "sign.ps1") -Check
$signing = $LASTEXITCODE -eq 0
if (-not $signing -and $RequireSigning) { throw "signing is required but not configured" }
Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $work
if ($StageRoot) { Remove-Item -Recurse -Force -ErrorAction SilentlyContinue (Join-Path $StageRoot "stage") }
New-Item -ItemType Directory -Force $stage, $OutDir, $work | Out-Null
Step "App $Version"
if ($AppBuildDir) {
    if (-not (Test-Path (Join-Path $AppBuildDir "codeSkydive.exe"))) { throw "AppBuildDir has no codeSkydive.exe: $AppBuildDir" }
    Copy-Item -Recurse (Join-Path $AppBuildDir "*") $stage
} else {
    & (Join-Path $appWin "build.ps1") -Configuration Release -Platform x64 -Version $Version -Clean
    Check-Exit "build.ps1"
    Copy-Item -Recurse (Join-Path $appWin "build\*") $stage
}
Step "Native helper"
if ($NativeExe) {
    if (-not (Test-Path $NativeExe)) { throw "NativeExe not found: $NativeExe" }
    Copy-Item $NativeExe (Join-Path $stage "codeskydive-native.exe")
} else {
    Push-Location (Join-Path $repo "native-win")
    try {
        if ($CargoTargetDir) { cargo build --release --locked --target-dir $CargoTargetDir } else { cargo build --release --locked }
        Check-Exit "cargo build"
    } finally { Pop-Location }
    $builtNative = if ($CargoTargetDir) { Join-Path $CargoTargetDir "release\codeskydive-native.exe" } else { Join-Path $repo "native-win\target\release\codeskydive-native.exe" }
    Copy-Item $builtNative $stage
}
Step "Node runtime $nodeVersion"
$cache = Join-Path $env:LOCALAPPDATA "codeskydive-build"
New-Item -ItemType Directory -Force $cache | Out-Null
$zip = Join-Path $cache $nodeZip
if (-not (Test-Path $zip) -or (Get-FileHash $zip -Algorithm SHA256).Hash -ne $nodeSha) {
    Invoke-WebRequest "https://nodejs.org/dist/$nodeVersion/$nodeZip" -OutFile $zip -TimeoutSec 300
}
if ((Get-FileHash $zip -Algorithm SHA256).Hash -ne $nodeSha) { throw "$nodeZip does not match its pinned SHA256" }
$unzipped = Join-Path $work "node"
Expand-Archive $zip $unzipped
New-Item -ItemType Directory -Force (Join-Path $stage "runtime") | Out-Null
Copy-Item (Join-Path $unzipped "node-$nodeVersion-win-x64\node.exe") (Join-Path $stage "runtime")
Copy-Item (Join-Path $unzipped "node-$nodeVersion-win-x64\LICENSE") (Join-Path $stage "runtime\LICENSE")

Step "Service"
$service = Join-Path $stage "service"
New-Item -ItemType Directory -Force $service | Out-Null
foreach ($item in @("bin", "src", "skills", "package.json", "package-lock.json", "LICENSE", "NOTICE.md")) {
    $srcItem = Join-Path $repo $item
    if (Test-Path $srcItem) { Copy-Item -Recurse $srcItem $service }
}
# The package's own version, so /health and the update check agree with the installer.
$pkgPath = Join-Path $service "package.json"
$pkg = Get-Content $pkgPath -Raw | ConvertFrom-Json
if ($pkg.version -ne $Version) {
    # A release builds from its version commit, so this only happens in a trial build of another commit.
    Write-Warning "package.json is $($pkg.version); the staged copy says $Version"
    $text = (Get-Content $pkgPath -Raw) -replace '"version":\s*"[^"]*"', "`"version`": `"$Version`""
    [IO.File]::WriteAllText($pkgPath, $text)
}
Push-Location $service
try {
    # npm from PATH installs; the bundled node.exe runs the result.
    npm ci --omit=dev --no-audit --no-fund --ignore-scripts; Check-Exit "npm ci"
} finally { Pop-Location }

# `npm ci --ignore-scripts` skips better-sqlite3's install script, leaving NO better_sqlite3.node. Build or fetch
# the native binding for the bundled Node ABI explicitly, then prove it loads inside the staged runtime.
Step "better-sqlite3 native addon for $nodeVersion"
$nodeExe = Join-Path $stage "runtime\node.exe"
$bsDir = Join-Path $service "node_modules\better-sqlite3"
$nativeBinding = Join-Path $bsDir "build\Release\better_sqlite3.node"
$abi = ((& $nodeExe -p "process.versions.modules").Trim())
$bsVer = (Get-Content (Join-Path $bsDir "package.json") -Raw | ConvertFrom-Json).version
$assetName = "better-sqlite3-v$bsVer-node-v$abi-win32-x64.tar.gz"
$releaseUrl = "https://github.com/WiseLibs/better-sqlite3/releases/download/v$bsVer/$assetName"
$tarCache = Join-Path $cache "node-$nodeVersion-$assetName"
$gotPrebuild = $false
if ((Test-Path $tarCache) -and (Get-Item $tarCache).Length -gt 500000) {
    $tarTmp = Join-Path $work $assetName
    Copy-Item $tarCache $tarTmp -Force
    & C:\Windows\System32\tar.exe -xzf $tarTmp -C $bsDir
    if ($LASTEXITCODE -eq 0 -and (Test-Path $nativeBinding)) { $gotPrebuild = $true }
}
if (-not $gotPrebuild) {
    foreach ($u in @($releaseUrl, "https://ghproxy.net/$releaseUrl", "https://gh-proxy.com/$releaseUrl")) {
        $tarTmp = Join-Path $work $assetName
        Remove-Item -Force -ErrorAction SilentlyContinue $tarTmp
        & curl.exe -sSL --fail --connect-timeout 8 --max-time 60 -o $tarTmp $u
        if ($LASTEXITCODE -eq 0 -and (Test-Path $tarTmp) -and (Get-Item $tarTmp).Length -gt 500000) {
            & C:\Windows\System32\tar.exe -xzf $tarTmp -C $bsDir
            if ($LASTEXITCODE -eq 0 -and (Test-Path $nativeBinding)) {
                Copy-Item $tarTmp $tarCache -Force
                $gotPrebuild = $true
                break
            }
        }
        Write-Warning "prebuild download failed, trying next source: $u"
    }
}
if (-not (Test-Path $nativeBinding)) {
    Step "Fallback: node-gyp rebuild better-sqlite3 against $nodeVersion"
    $hostNodeDir = Split-Path -Parent (Get-Command node).Source
    $nodeGyp = @((Join-Path $hostNodeDir "node_modules\npm\node_modules\node-gyp\bin\node-gyp.js"),
        (Join-Path $hostNodeDir "node_modules\node-gyp\bin\node-gyp.js"),
        "$env:APPDATA\npm\node_modules\node-gyp\bin\node-gyp.js") | Where-Object { Test-Path $_ } | Select-Object -First 1
    if (-not $nodeGyp) { throw "better_sqlite3.node missing and node-gyp.js was not found" }
    Push-Location $bsDir
    try { & $nodeExe $nodeGyp rebuild --release --target=$nodeVersion --arch=x64; Check-Exit "node-gyp rebuild" } finally { Pop-Location }
}
if (-not (Test-Path $nativeBinding)) { throw "better_sqlite3.node was not produced in stage" }

# Smoke: run real work in the staged service with the bundled node, isolated from the user's live state
# dirs. Every state/config path the service reads (src/config.js, platform/win32.js, state-store/store.js,
# permission-broker.js, modelpacks/instance.js, service.js, desk.js, live-queue.js) is redirected into a
# throwaway dir on the child only; parent env is never mutated, so smoke cannot open the live database.
$smokeState = Join-Path $work "smoke-state"
New-Item -ItemType Directory -Force $smokeState | Out-Null
$smokeEnv = [ordered]@{
    CODESKYDIVE_LOG_DIR = $smokeState
    CODESKYDIVE_STATE_FILE = (Join-Path $smokeState "state.db")
    CODESKYDIVE_TOKENS_FILE = (Join-Path $smokeState "tokens.json")
    CODESKYDIVE_CONFIG = (Join-Path $smokeState "config.json")
    CODESKYDIVE_PERMISSION_STATE_DIR = (Join-Path $smokeState "perm")
    CODESKYDIVE_PACKS_FILE = (Join-Path $smokeState "modelpacks\packs.json")
    CODESKYDIVE_VOICE_DIR = (Join-Path $smokeState "voice")
    CODESKYDIVE_DESK_DIR = (Join-Path $smokeState "desk")
    CODESKYDIVE_QUEUE_DIR = (Join-Path $smokeState "queue")
}
function Invoke-StagedNode([string[]]$NodeArgs, [string]$What) {
    $psi = [System.Diagnostics.ProcessStartInfo]::new()
    $psi.FileName = $nodeExe
    $psi.WorkingDirectory = $service
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    foreach ($k in $smokeEnv.Keys) { $psi.EnvironmentVariables[$k] = $smokeEnv[$k] }
    # ArgumentList is .NET Core only; PS 5.1 (.NET Framework) has Arguments. Quote both ways.
    $psi.Arguments = ($NodeArgs | ForEach-Object { Escape-StageArg $_ }) -join " "
    $p = [System.Diagnostics.Process]::Start($psi)
    $outTask = $p.StandardOutput.ReadToEndAsync()
    $errTask = $p.StandardError.ReadToEndAsync()
    if (-not $p.WaitForExit(30000)) {
        try { $p.Kill($true) } catch {}
        throw "$What timed out (30s)"
    }
    $out = $outTask.GetAwaiter().GetResult()
    $err = $errTask.GetAwaiter().GetResult()
    if ($p.ExitCode -ne 0) { throw "$What failed ($($p.ExitCode)): $err`n$out" }
}
Invoke-StagedNode @("--input-type=module", "-e", "await import('@modelcontextprotocol/sdk/server/index.js')") "service module check"
Invoke-StagedNode @("bin\codeskydive.js", "help") "service CLI check"
Invoke-StagedNode @("-e", "const Database=require('better-sqlite3');const db=new Database(':memory:');if(db.prepare('SELECT 1 AS ok').get().ok!==1)process.exit(2);db.close();") "better-sqlite3 SELECT 1 check"
Invoke-StagedNode @("--input-type=module", "-e", "const {StateStore}=await import('./src/state-store/store.js');const s=new StateStore(process.env.CODESKYDIVE_STATE_FILE,{legacy:false});s.close();") "StateStore migration check"

# StageOnly: record the real staged evidence and exit before signing/ISCC. No windows.json, no fake size.
if ($StageOnly) {
    $stageBytes = (Get-ChildItem $stage -Recurse -File | Measure-Object Length -Sum).Sum
    $manifest = [ordered]@{
        version = $Version
        stageOnly = $true
        stagePath = $stage
        node = $nodeVersion
        nodeAbi = $abi
        betterSqlite3Version = $bsVer
        betterSqlite3Abi = $abi
        betterSqlite3Node = $nativeBinding
        sqliteSmoke = $true
        stateStoreSmoke = $true
        uncompressedStageBytes = [int64]$stageBytes
        signed = [bool]$signing
    }
    $manifestPath = Join-Path $OutDir "stage-manifest.json"
    $manifest | ConvertTo-Json -Depth 4 | Set-Content -Encoding UTF8 $manifestPath
    Step "StageOnly complete: $stage"
    exit 0
}

$exes = Get-ChildItem $stage -Recurse -Include *.exe | Where-Object { $_.FullName -notlike "*\node_modules\*" } | ForEach-Object FullName
if ($signing) {
    # Ours only: node.exe and the Microsoft runtime executables already carry their publishers' signatures.
    $unsigned = @($exes | Where-Object { (Get-AuthenticodeSignature $_).Status -ne "Valid" })
    Step "Sign $($unsigned.Count) executables"
    & (Join-Path $appWin "sign.ps1") @unsigned
    Check-Exit "sign.ps1"
}

Step "Installer"
$isccArgs = @("/Q", "/DAppVersion=$Version", "/DStageDir=$stage", "/DOutDir=$OutDir",
              "/DIconFile=$(Join-Path $appWin 'src\codeSkydive.Win\Assets\codeSkydive.ico')")
if ($signing) {
    $signer = "powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$(Join-Path $appWin 'sign.ps1')`" `$f"
    $isccArgs += @("/DSign", "/Sosd=$signer")
}
& $iscc @isccArgs (Join-Path $appWin "installer\codeSkydive.iss")
Check-Exit "ISCC"
$setup = Join-Path $OutDir "codeSkydive-Setup-$Version.exe"
$stable = Join-Path $OutDir "codeSkydive-Setup.exe"
Copy-Item $setup $stable -Force

$signedAll = $signing -and ((Get-AuthenticodeSignature $setup).Status -eq "Valid")
$result = [ordered]@{
    version = $Version
    setup = $setup
    setup_sha256 = (Get-FileHash $setup -Algorithm SHA256).Hash.ToLowerInvariant()
    stable = $stable
    size = (Get-Item $setup).Length
    node = $nodeVersion
    signed = [bool]$signedAll
    executables = @($exes | ForEach-Object { [ordered]@{ file = $_.Substring($stage.Length + 1); signature = "$((Get-AuthenticodeSignature $_).Status)" } })
}
$result | ConvertTo-Json -Depth 4 | Set-Content -Encoding UTF8 (Join-Path $OutDir "windows.json")
Step "Done: $setup (signed: $signedAll)"
