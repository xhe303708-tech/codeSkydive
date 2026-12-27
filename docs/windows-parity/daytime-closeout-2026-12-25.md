# Daytime merge, deployment and budgeted live verification (2026-12-25 14:50–15:05 CST)

This note records the coordinator-led 5-lane completion, Main's post-merge fixes, the live switchover and the real API model verification after the user raised the API HTTP budget from 30 to 60 (`"预算 我给你加30"`).

## 1. Final merge gates (all green)

- Full Node suite (`node test/run.js`): **1099 tests, 1092 pass, 0 fail, 7 skipped** (skips are macOS-only), clean exit in ~6.7 s.
  Log: `%TEMP%\osd-5lane\main-full-final.log`.
- Rust helper tests: **66/66 pass** (Lane C, before build). Helper binary:
  `%TEMP%\osd-cargo-target\release\codeskydive-native.exe`, 1,216,000 bytes,
  SHA-256 `F62E86050FE7D439961D18E1227B5015C6B17D59AF8AB4305C84C70615481074`.
- WinUI isolated Release build (`laneD`): exit 0, 0 errors. Publish directory
  `%TEMP%\osd-overhaul-build\winui-laneD` (`codeSkydive.exe` SHA-256 `FE4708667AC709C956F1D969161CD726ED29F441BB47ABFBB4DBE10106ED565A`).
- Protected files & 300-line gate (`scripts/win-overhaul/main-verify-gates.mjs`):
  `ok=true`, **32/32 protected SHA-256 matched**, **0 line-limit violations**, `HEAD` unchanged at
  `ee11d5206ac925393d4666a2d0d27c712e729bbc` (nothing committed).
  Final gates JSON: `%TEMP%\osd-5lane\gates-main-final.json` (and pre-switch `gates-main-pre-switch.json`).

## 2. Budget `cap: 60` (new +30 granted by user)

- Ledger `%LOCALAPPDATA%\codeSkydive\overhaul-api-ledger.json`:
  - Added top-level `"cap": 60` and `budgetNotes` array; preserved all 30 historical `requests` (`idx` 1–30) and historical totals unmodified.
  - Pre-change ledger backed up to `%LOCALAPPDATA%\codeSkydive\backups\pre-budget-cap60-20261225-145026\overhaul-api-ledger.json`.
- `src/local/convention-ruler.js` `ledgerHasRoom(ledger, cap)` now accepts an optional explicit cap or `ledger.cap`, defaulting to **30** when absent (backwards compatible). New assertions added to `test/local-convention.test.js` (`http:30/cap:60` allowed, `http:60/cap:60` refused, explicit arg override).
- Exact live spend: **12 new HTTP requests** (`idx` 31–42), **all `POST /chat/completions` HTTP 200** on `gpt-6.3-astra` (via `Vision.locate`), no retries, no 4xx probes (we deliberately did not call `/responses` or `/audio/speech` on `nexoapi.net`).
  - After run: `totals.http = 42`, `totals.inference = 41`, `cap = 60`, **18 of the newly granted 30 calls still remain**.
- Hard budget enforcement during live tests: `Vision` `baseUrl` pointed at an ephemeral loopback choke-point proxy (`http://127.0.0.1:<port>/v1`). The proxy only forwarded `POST /chat/completions` and wrote a `pending` ledger record via atomic temp-file rename **before** calling upstream (so a process kill could never cause unrecorded spend), then updated status/tokens on completion. Non-chat paths were rejected locally with 403 and exhausted budget with 429 (0 occurrences observed).

## 3. TTS fixes and verified local Chinese voice (0 API budget)

Root causes found:
1. User had only downloaded `x-asr-zh-en` (an **ASR** recognition model); no local TTS model existed under `voice\tts-models\`, and cloud `tts-1` returns 404 on this provider.
2. `src/voice/tts-worker.js` passed `espeakDir` to sherpa-onnx, but the native addon key is `dataDir` (verified in native `.node` strings and `types.js`). Fixed to pass `vits.dataDir = model.espeakDir`; removed ineffective `dictDir`.
3. `src/voice/tts-local.js` `done()` lacked a `catch` around `readFileSync`/`Float32Array`/silence checks, and `new Float32Array(buffer, byteOffset, ...)` could throw on non-4-byte-aligned offsets. Now slices an aligned `ArrayBuffer` and `reject(e)` on failure (so errors return HTTP fallback instead of an uncaught exception that could crash Node).

Verification on the **live running service**:
- Installed `melo-zh-en` (163 MB, 0 API cost) through `POST /voice/tts/install` (`installed: true`, 100%). Settings stayed at defaults (`engine: "auto"`, `modelId: "melo-zh-en"`, `speakMode: "final"`).
- `POST /voice/tts/speak` (`engine: "local"`): HTTP 200, `Content-Type: audio/wav`, `X-TTS-Engine: local`, 507,212 bytes, 44.1 kHz, 5.75 s, peak 0.2482, RMS 0.0411 (`nonSilent=true`). **Played audibly through the PC speakers via `SoundPlayer.PlaySync()`**.
- `POST /voice/tts/speak` (default `engine: "auto"`): HTTP 200, `audio/wav`, `X-TTS-Engine: local` (no cloud TTS involved).

## 4. Live switchover to the new WinUI + helper + JS

- Fixed a PowerShell 5.1 bug in `scripts/win-overhaul/main-switchover.ps1`: `Copy-Item -Recurse "$src\*" $newDir` failed with `CopyContainerItemToLeafError`. Replaced directory-tree copies (backup, deploy, rollback and generated `rollback.ps1`) with `robocopy /E` checking exit code `< 8`. Script remains 281 lines (≤300).
- Executed `main-switchover.ps1 -Apply` cleanly; backups and per-backup `rollback.ps1` live under:
  - `%LOCALAPPDATA%\codeSkydive\backups\pre-switchover-20261225-145120\` (pre-first-switchover state)
  - `%LOCALAPPDATA%\codeSkydive\backups\pre-switchover-20261225-150201\` (latest pre-reload backup)
- Deployed helper to `native-win\target\release\codeskydive-native.exe` and live app dir (SHA-256 verified `F62E86...`); deployed WinUI publish to `app-win\src\codeSkydive.Win\bin\x64\Release\net10.0-windows10.0.26100.0\win-x64`.
- Live after final reload: `codeSkydive.exe` running from live app dir, new node service child PID `50048` (`started` `2026-12-25T07:02:34.518Z`), `GET /health` OK (`provider=cs`, `model=gpt-6.3-astra`), `GET /local-packs` 200 (`local-maiui-2b` listed, runtime `installed=false`), `GET /agent/permission` returns `mode="ask-risky"`, `admin.enabled=false`.

## 5. Live model grounding and physical click precision (on self-spawned Calculator only)

All tests ran on a self-spawned Windows 11 Calculator window (322×534, isolated helper pipe, pre-existing windows excluded and untouched; test window closed by its exact HWND at the end). Evidence JSONs:
- `%TEMP%\osd-5lane\live-click-ab-result.json` (raw model points + ledger trace)
- `%TEMP%\osd-5lane\phaseA-D-result.json` (fixed local-first and physical click runs)

| Measurement | Result |
|---|---|
| Raw API model (`Vision.locate`, calibration `pixels`, clean image, 12 buttons) | **12/12 inside ground-truth UIA button bbox (100%)**, mean center error **0.7 px**, max **1.1 px** (individual points ~0.5–1.1 px). API latency ~1.6–4.6 s per locate (avg ~2.6 s). |
| Local-first `locateLocalFirst` (`uiaLabel` Chinese UIA labels) | **11/12 local hits, all inside target (`via=local-uia`), avg 0.9 ms, 0 network calls**. Only `C` (`"清除"`) deferred locally due to genuine ambiguity with adjacent `CE` (`"清除条目"`). |
| Local-first `locateLocalFirst` (natural Chinese e.g. `"数字 7 按钮"`, `"加号按钮"`) | Before `text-match.js` fix: **4/12**. After fix: **11/12 local hits, all inside target, avg 0.9 ms, 0 network calls**. |
| Physical click with **raw model points** typing `7`, `4`, `9` | Calculator UIA display changed `0` → **`749`** (`matched=true`). |
| Physical click with **local-first points** computing `7 + 8 =` | Calculator UIA display = **`15`** (`matched=true`). |
| Physical click with **local-first points** computing `6 × 9 =` | Calculator UIA display = **`54`** (`matched=true`). |
| Physical route proof | **15/15 clicks `via="send-input"`** and **15/15 actual screen coordinates inside target button screen rect**; **0 network fetches** during local-first calls (spy-verified). |

`src/local/text-match.js` fixes that enabled local-first hits (unit tested in `test/local-ground.test.js`):
- `normalizeText` now preserves operator glyphs (`+ - = × ÷ * / % . ± √` and fullwidth equivalents) instead of stripping them to empty strings.
- `coreLabel` strips UI chrome nouns (`按钮`/`button` etc.) and `数字`/`number` prefixes before digits, and maps single Chinese numerals (`七` ↔ `7`); operator aliases map `加`/`加号`/`+` etc. to canonical symbols.
- Prefix/inclusion scores for substring matches now scale by overlap length ratio so exact `"加"` is not judged ambiguous against `"记忆加法"` (M+). Two truly identical labels (`"OK"` × 2) still return `ambiguous: true` (existing test unchanged).

## 6. Items intentionally NOT done (awaiting user decision / security boundary)

1. **Local vision brain download**: `MAI-UI-2B` (~1.55 GB / 1.48 GiB) + `llama.cpp` runtime have **not** been downloaded. Contract v2 requires explicit user consent. User must approve downloading both (~2–4 GB disk/VRAM footprint) before local VLM grounding/planning can run offline.
2. **Installer `.exe` / `windows.json`**: Inno Setup (`ISCC.exe`) is not installed on this machine, so no compressed installer or compressed `size` was produced or fabricated. `app-win/package.ps1 -StageOnly` was verified end-to-end (ABI 147, `better-sqlite3` 12.11.1 prebuild, smoke tests passed; uncompressed real-app stage manifest 353.53 MiB at `%TEMP%\osd-5lane\package-stage-manifest-real-app.json`). The ≤150 MB compressed installer goal remains unmeasured until Inno Setup 7 is installed and `package.ps1` (without `-StageOnly`) runs.
3. **External `claude-code` browser control**: external `claude-code` MCP client retries roughly every 2.5 min targeting Google Chrome and is denied with `mcp_browser_off` (`src/executor/mcp-browser.js`). Left untouched — enabling "Let connected agents control browsers" is the user's security choice.
4. Rollback command if ever needed:
   `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\win-overhaul\main-switchover.ps1 -Rollback %LOCALAPPDATA%\codeSkydive\backups\pre-switchover-20261225-150201`
