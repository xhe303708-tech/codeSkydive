# codeSkydive Local-First Perception + Small-Package On-Demand Model Packs (APPROVED CONTRACT v2)

**Status**: APPROVED by user on 2026-12-25. This file supersedes the draft v1. Execute per the ownership rules below.

## 0. Locked user decisions (do not re-ask, do not change)

1. **Official local model pack catalog contains ONLY `MAI-UI-2B`** (+ its shared `llama-server` runtime pack).
   - **Do NOT** include Dexter-1 or UI-TARS-7B in the official pack catalog (user did not select them).
   - **Do NOT** include `Qwen2.5-VL-3B` or `GUI-Actor-3B` (upstream `qwen-research` non-commercial license, NOT safe for external product distribution). **Do NOT** include `GUI-Actor-7B` in default packs (~16 GB bf16 weights exceed 12 GB VRAM).
   - Users may still configure a custom local OpenAI-compatible endpoint URL in advanced settings (user-supplied server, we bundle no weights for it).
2. **Default planning mode is `dcc-hybrid` (Device-Cloud Collaboration)**, selectable in Settings among:
   - `dcc-hybrid` (DEFAULT): cloud API planner proposes next action -> local perception/grounding resolves target locally when confident -> local monitor checks post-action outcome and performs local recovery ladder first -> cloud escalation with concise `Error Summary` + 3-shot local-window only when local ladder is exhausted AND privacy guard says clean.
   - `cloud-plan-local-perceive`: every planning step goes to cloud planner, but screenshot, OCR, UIA, grounding verification, and post-click checks run locally.
   - `local-only`: zero screenshots leave the machine. Uses installed `MAI-UI-2B` pack + local UIA/OCR loop; on local failure or 2 unrecovered repeats, pauses and asks the user.
3. **Coordinate-convention ruler calibration is allowed**, with cloud calibration strictly inside existing **<=30 total real API call budget**: allocate **<=6 calls** from the 30 budget (never additive on top of 30). Local models calibrate with **0 API calls**. All live API calls happen ONLY at integration stage (Task #8), never from subagents/unit tests, and are appended to `%LOCALAPPDATA%\codeSkydive\overhaul-api-ledger.json`.
4. **Tiny base installer (target <=150 MB compressed) + everything local-model-related downloaded on demand**, following the existing X-ASR voice model download UX. No single 2 GB offline installer required.

## 1. File ownership and non-overlap (STRICT)

Local-first implementation is dispatched by Organizer `o_0002u3ItjVN` to an existing lane sequentially (never exceeding 10 active subagents; Main does not create a second Organizer).

### Owned and written NOW by the local-first lane (all NEW files, zero overlap with Lanes 1-10)

- `src/modelpacks/catalog.js`, `src/modelpacks/download.js`, `src/modelpacks/llama-server.js`, `src/modelpacks/manager.js`, `src/modelpacks/routes.js`, `src/modelpacks/index.js` (split further if any file approaches 200-300 lines).
- `src/local/text-match.js`, `src/local/perceive.js`, `src/local/verify.js`, `src/local/privacy-guard.js`, `src/local/convention-ruler.js`, `src/local/zoom-in.js`, `src/local/maiui-client.js`, `src/local/dcc.js`, `src/local/replay-cache.js`, `src/local/index.js`.
- Unit tests with fakes/temp dirs/port 0 ONLY: `test/local-ground.test.js`, `test/local-convention.test.js`, `test/local-privacy-dcc.test.js`, `test/local-modelpacks.test.js`.
  - **Never** name tests `test/win-*.test.js` (Lane 10 owns that pattern) and never modify existing `package.json` test scripts (existing `npm test` already globs `test/*.test.js` via `scripts/run-tests.mjs`; verify before relying).
- `app-win/src/codeSkydive.Win/Strings/LocalAiStrings.cs` (inline en-US / zh-Hans / zh-Hant Taiwan terms: 滑鼠/鍵盤/視窗/螢幕/應用程式/語音播報; do NOT touch `.resw`).
- `app-win/src/codeSkydive.Win/Settings/LocalAIPane.cs` (and `LocalAIPane.Cards.cs` / `LocalAIPane.Advanced.cs` if >250 lines).

### Hard NO-TOUCH for local-first lane (owned by active Lanes or Main)

- Do NOT edit `src/agent/http.js` (Lane 4), `src/vision/cascade.js` / `coords.js` / `calibrate.js` / `computer-use.js` (Lane 5), `src/agent/loop.js` / `narrative.js` / `futility.js` / `shots.js` (Lane 4), `src/executor/native.js` / `src/platform/win32.js` (Lane 3), `native-win/**` (Lanes 1-2), `Settings/SettingsPane.cs` / `SystemPanes.cs` / `HudView*.cs` (Lane 8), `src/agent/chat.js` / `settings.js` / `src/vision/provider.js` / `src/voice/*` (protected or Lane 6).
- **Local-first modules MUST be self-contained and take their runtime dependencies by injection** (functions like `frame(req)`, `uia(req)`, `locateCascade(args)`, `askPlanner(payload)` passed as arguments from callers). **Never statically import WIP modules** owned by other lanes (`cascade.js`, `loop.js`, `native.js`, `permission-broker.js`). Static import of stable existing helpers that are untouched (`../http-body.js`, `../tokens.js`, `../config.js` read-only) is fine only after verifying those files are not in the 32 protected modified files.

### Integration seams owned by Main (Task #8) AFTER Lanes 3/4/5/8 complete (Organizer must leave to Main, do not race)

1. `src/http.js` (unowned by lanes, Main edits at integration to be extra safe): add `import { localPacksRoute } from "./modelpacks/routes.js";` and after the `/voice/` dispatch line add `if (url.pathname.startsWith("/local-packs")) return localPacksRoute(req, res, url);`. It sits after `authorizeHttp` so master-token auth applies automatically.
2. `src/vision/cascade.js`: consult `src/local/text-match.js` exact/high-score local UIA/OCR match BEFORE cloud grounding and BEFORE local VLM grounding when match is unambiguous (score >=0.9 and unique by margin >=0.15); pass a verified local hit `{point, box, source: "local-uia" | "local-ocr", score}` straight through the existing precision box-return contract.
3. `src/agent/loop.js`: wrap action dispatch with `src/local/dcc.js` policy check (mode, local monitor outcome, local recovery ladder budget, `privacy-guard` gate before cloud escalation, `Error Summary` string into `shots`/`context` without changing system role), reusing Lane 4's `narrative.js` / `futility.js` interfaces via injection.
4. Settings navigation: register `LocalAIPane` ("Local AI / 本地 AI") in `SettingsPane.cs` / `SystemPanes.cs` using `LocalAiStrings.cs`.
5. `app-win/package.ps1` and `app-win/installer/codeSkydive.iss` (Main exclusive).

## 2. Base installer budget and `package.ps1` bug (Main at Task #8)

- Measured on this machine: `codeskydive-native.exe` 0.94 MB, Node `src/` 1.5 MB, root production deps only `@modelcontextprotocol/sdk` and `better-sqlite3` (`--omit=dev` drops ~36 MB dev packages), WinUI self-contained publish dir 242.5 MB uncompressed (includes `onnxruntime.dll` 20.7 MB, `DirectML.dll` 17.8 MB). Installer uses Inno `lzma2/max` per-user (`PrivilegesRequired=lowest`), keeps user data under `%APPDATA%` and `%LOCALAPPDATA%\codeSkydive` across upgrades (`[InstallDelete]` only clears `{app}\service` and `{app}\runtime`). Target compressed base installer `size` <=150 MB, measured from `windows.json` after an isolated package build (never hardcode or fake size).
- **Confirmed packaging defect**: `app-win/package.ps1` (~line 95) runs `npm ci --omit=dev --ignore-scripts` in a fresh stage dir. `better-sqlite3@12.11.1` has no bundled `prebuilds/` dir (its `.node` lives only in `build/Release/better_sqlite3.node` and is produced by its install script `prebuild-install || node-gyp rebuild --release`). Existing smoke test (~lines 100-101) only imports MCP SDK and runs `bin\codeskydive.js help`, so broken builds pass packaging and crash at user runtime when `src/state-store/store.js` loads `better-sqlite3`.
- **Required fix in `package.ps1`**:
  1. Allow `-StageDir` / `-OutDir` overrides (or respect existing `-OutDir` with isolated stage temp under `OutDir`) so package testing NEVER wipes `app-win/src/codeSkydive.Win/bin` or touches the running `codeSkydive.exe`. Keep default behavior compatible when flags omitted.
  2. After `npm ci --ignore-scripts`, run `prebuild-install` (from stage `better-sqlite3\node_modules\.bin` or its dependency tree) with `--target=v26.15.0` (matching the bundled Node `v26.15.0` ABI — read the pinned version constant in `package.ps1`, do not hardcode blindly if constant changes). If no prebuild exists for win-x64 Node v26.15.0, fail loudly or rebuild using bundled node headers — NEVER copy dev machine Node 25 `.node` binaries.
  3. Add hard smoke gate using `$stage\runtime\node.exe` with `cwd=$stage\service`:
     - `require('better-sqlite3')` -> `new Database(':memory:').prepare('SELECT 1 AS ok').get().ok === 1`;
     - initialize `src/state-store/store.js` against a temp state dir and close cleanly.
     - Any failure MUST throw and abort packaging.
- Signing: use existing `sign.ps1` path (already skips Microsoft/Node signed binaries); unsigned local dev test build reports `signed:false` honestly and never sets `-RequireSigning` unless user provides certificate. Add third-party notices for MAI-UI (Apache-2.0 upstream link), `llama.cpp` (MIT), and bundled `chat_template.jinja` (from `Tongyi-MAI/MAI-UI-2B`, Apache-2.0) into download pack `NOTICE` files placed inside each pack folder under `stateDir()/modelpacks` (NOT in base installer).

## 3. Storage layout (never inside `{app}`)

- Root default: `path.join(platform.stateDir(), "modelpacks")` = `%LOCALAPPDATA%\codeSkydive\modelpacks`. Override via `settings.storageDir` (user can pick D: drive).
- Layout: `<root>/runtime/llama/<tag>/...`, `<root>/models/local-maiui-2b/{model.gguf, mmproj.gguf, chat_template.jinja, manifest.json, NOTICE.txt}`, `<root>/packs.json` (settings), `<root>/locks/*.json`.
- On `storageDir` change: only affect NEW downloads until user clicks "Move existing files" (offer move with progress, verify size+sha256 after move, then delete old). Before downloading, compute required free space (`totalBytes * 1.15` + runtime bytes) and check disk free space (`GetDiskFreeSpaceExW` via PowerShell one-shot or fs statfsSync if available on Node v26 — Node `fs.statfsSync` exists, use it!). If insufficient, return 400 with required/free MB so UI shows a clear message.

## 4. Catalog and download engine (verified URLs and SHA-256)

### Runtime pack `runtime-llama`

- Source: GitHub `ggml-org/llama.cpp` releases. **Do NOT use `/releases/latest`** (it returns pointer tag `v1.2.0` with only `nightly-tag.txt`). Fetch `https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=8` via `HttpClient`/fetch with `User-Agent` and `Accept: application/vnd.github+json`, pick the newest tag matching `/^b\d+$/`, cache resolved metadata 24h in `<root>/cache/llama-release.json` with offline fallback to last good tag.
- Assets from `https://github.com/ggml-org/llama.cpp/releases/download/<tag>/`:
  - Primary on CUDA 13-capable NVIDIA driver (detect driver via `nvidia-smi --query-gpu=driver_version --format=csv,noheader` and >=580, or try CUDA13 then fallback):
    - `llama-<tag>-bin-win-cuda-13.5-x64.zip`
    - `cudart-llama-bin-win-cuda-13.5-x64.zip`
  - Fallback 1 (any DirectX 12 GPU, AMD/Intel/old NVIDIA): `llama-<tag>-bin-win-vulkan-x64.zip`
  - Final fallback: same CUDA13 or Vulkan binary launched with `-ngl 0` (CPU mode) if GPU smoke run fails.
  - Mirror prefixes for GitHub zips: reuse project convention from `src/voice/catalog.js` (`GH_MIRRORS = ["https://ghproxy.net/", "https://gh-proxy.com/"]`, prefix before full GitHub URL) plus origin URL first in `official` mode. Note known China reality: GitHub release assets can run at 1-7 KB/s -> `tooSlow` mirror switching is essential.
- Extract with Windows system `C:\Windows\System32\tar.exe` (NOT Git's GNU tar) just like `src/voice/fetch.js` `extract()`, or PowerShell `Expand-Archive` for `.zip` into temp dir then atomic rename. Record release tag + asset URLs + SHA-256 in `manifest.json`.
- After extraction, smoke run `<llama-server.exe> --version` and `--list-devices` (timeout 15s). Report `gpuBackend: "cuda13" | "vulkan" | "cpu"` in status.

### Model pack `local-maiui-2b` (exact verified sizes & SHA-256)

- Repo (GGUF): `mradermacher/MAI-UI-2B-GGUF` (community quant of upstream `Tongyi-MAI/MAI-UI-2B`, upstream license `apache-2.0`).
  - **Verified NOT on ModelScope** (`https://modelscope.cn/api/v1/models/mradermacher/MAI-UI-2B-GGUF` -> 404). Never list ModelScope as a mirror for GGUF files.
  - File 1: `MAI-UI-2B.Q4_K_M.gguf` -> local name `model.gguf`
    - exact size: **`1107410400`** bytes (1056.1 MiB, from HF blobs API)
    - `sha256`: `b94cb3016fba2a47ea8de73e2dd647e47547d9367bf40c45118350ad50554784` (verified)
  - File 2: `MAI-UI-2B.mmproj-Q8_0.gguf` -> local name `mmproj.gguf` (chosen over 781.4 MiB f16 to save **357 MB** download; smoke-check accuracy at integration)
    - exact size: **`445053216`** bytes (424.4 MiB, confirmed via HF blobs API and `Content-Range` `bytes 0-0/445053216`)
    - `sha256`: `abeaacca571eeaf59ff193d3485025d0e532cd9c04501ef6779a685182fe561e` (verified)
  - URLs per GGUF file (in `china` mode order, `auto` mode sorts by quick 1MB speed probe with 3s timeout):
    1. `https://hf-mirror.com/mradermacher/MAI-UI-2B-GGUF/resolve/main/<file>` (verified reachable + HTTP 206 range resume from this machine; redirects to HF CDN `cas-bridge.xethub.hf.co` which also honored 206)
    2. `https://huggingface.co/mradermacher/MAI-UI-2B-GGUF/resolve/main/<file>` (origin; direct HF timed out on this China machine, keep for global/overseas users)
  - File 3: `chat_template.jinja` -> local name `chat_template.jinja` (5,292 bytes from upstream `Tongyi-MAI/MAI-UI-2B`):
    - China order: `https://modelscope.cn/models/Tongyi-MAI/MAI-UI-2B/resolve/master/chat_template.jinja` (verified 200 from here), `https://hf-mirror.com/Tongyi-MAI/MAI-UI-2B/resolve/main/chat_template.jinja`, `https://huggingface.co/Tongyi-MAI/MAI-UI-2B/raw/main/chat_template.jinja`.
    - Validation: non-empty, contains `<tool_call>` and `<|im_end|>`, size between 3 KB and 20 KB.
  - **Total model files download**: **~1.48 GB** (`1480.5 MiB`), plus `runtime-llama` zip(s) (measure real size via Content-Length at runtime and display on card — do NOT invent MB for llama zip).
  - Estimated runtime VRAM: **~2.5-3.5 GB** (`-ngl 99`, KV q8_0, bounded image tokens).
  - Badge/labels on card (honest, English + zh-Hans + zh-Hant):
    - Name: `MAI-UI-2B Local Brain`, badges: `Recommended`, `Bilingual 中/EN`, `Lightweight 2B`.
    - Show upstream links (`https://huggingface.co/Tongyi-MAI/MAI-UI-2B`, paper `https://arxiv.org/abs/2512.22047`) and `License: Apache-2.0 (upstream model); GGUF quantization by community (mradermacher)` in tooltip/details.
    - **Honest capability note on card**: good at local text/element grounding and offline screen checks; fine-grained icon pointing is assisted by local zoom-in + UIA/OCR snap. Do NOT print "73.5% ScreenSpot-Pro" (that is the 32B+zoom score).

### Download engine `src/modelpacks/download.js` (model packs must NOT use voice `download()` directly because it deletes `.part` on error)

- Reuse/adapt ideas from `src/voice/fetch.js` (stall timeout 60s, `tooSlow` ETA >120s switch when alternatives exist, `AbortSignal` immediate cancel without switching) but implement resumable download in `src/modelpacks/download.js`:
  - Write to `<dest>.part` and metadata `<dest>.part.json` (`{sha256, totalBytes, etagOrUrl}`). Only resume `.part` if its `.part.json` `sha256` equals current file's expected SHA-256 and `.part` byte length `< totalBytes`.
  - Send `Range: bytes=<existing>-` when `existing > 0`. **Append ONLY on HTTP 206 AND `Content-Range` start === existing.** If server returns HTTP 200 (observed on ModelScope small files!), truncate `.part` and start from 0.
  - Keep `<dest>.part` on network stall/mirror exhaustion (do NOT delete partial progress!) so user clicking retry resumes. Delete `.part` only on user cancel or explicit remove or SHA-256 mismatch.
  - Compute SHA-256 over the full completed file while writing (for resumed downloads, hash existing `.part` prefix first before streaming remainder), compare lowercase hex to expected `sha256`. Mismatch -> delete `.part` + `.part.json`, throw `checksum mismatch`.
  - Only after hash passes: `renameSync(<dest>.part, <dest>)`, unlink `.part.json`, write `manifest.json` and `NOTICE.txt`.
- `manager.js` (`ModelPackManager` class, modeled on `src/voice/models.js` `VoiceModels`):
  - Single shared `runtimeJob` promise deduplicates concurrent `runtime-llama` installs when model install auto-pulls runtime.
  - `list()` returns `{ runtime: {installed, state, progress, error, version, gpuBackend, path, sizeBytes}, packs: [{id, name, detail, languages, sizeBytes, vramEstimate, license, licenseUrl, upstreamUrl, recommended, installed, state: "not-installed"|"downloading"|"paused"|"installed"|"error", progress, downloadedBytes, totalBytes, speedBps, etaSec, error, dir, dirSizeBytes, enabledFor: ["grounding","monitor","local-plan"]}], settings }`.
  - `cancel(id)` aborts current fetch and keeps `.part` (state -> `"paused"`). `remove(id)` stops `llama-server` if running this pack, aborts job, deletes pack directory under `<root>/models/<id>` only (never custom user paths), reports freed bytes. Optional `removeRuntime` frees `runtime-llama` when no installed model uses it.

## 5. Local `llama-server` lifecycle and security (`src/modelpacks/llama-server.js`)

- Binary only binds loopback: `--host 127.0.0.1 --port <free ephemeral port>` (find port via `net.createServer().listen(0)` then close before spawn, retry up to 5 times on bind race). Pass `--api-key <random 32-byte hex>` generated per process launch and stored only in memory.
- Verified CLI flags from llama.cpp `tools/server/README.md`:
  - `-m <model.gguf> --mmproj <mmproj.gguf> --mmproj-offload` (offload default on)
  - `--chat-template-file <packDir>/chat_template.jinja` and `--jinja` (uses MAI-UI's own template, including `<tool_call>{...}</tool_call>` rendering)
  - `-c 8192` (context size configurable 4096-16384; do not default huge context)
  - `--image-min-tokens 256 --image-max-tokens 1536` (configurable; bounds vision tokens per screenshot so VRAM stays ~2.5-3.5 GB; adjust only after measuring on this 12 GB RTX 5070)
  - `-ctk q8_0 -ctv q8_0` (KV cache quantization flags verified in official README)
  - `-ngl 99` for CUDA/Vulkan (`-ngl 0` for CPU fallback); `--no-warmup` optional (keep warmup only once at launch so first real request isn't slow — actually leave default warmup ON at launch, not per request).
  - GPU VRAM precheck: run `nvidia-smi --query-gpu=memory.free --format=csv,noheader,nounits` (5s timeout, tolerate missing `nvidia-smi`). Require free MiB >= `estimatedVramMiB + 1500` (leave >=1.5 GB headroom for Windows desktop). If free VRAM is too low, fail start cleanly with an actionable user message ("Close other GPU apps or switch to local-only text/UIA mode") rather than letting driver OOM freeze the desktop.
- **Idle VRAM release**: default `idleMinutes = 10` (settings selectable 5/10/30 or `0` = never). Reset timer on each inference HTTP request. On expiry, gracefully terminate `llama-server` child (`taskkill /PID <pid> /T` without `/F` first? Node `child.kill()` sends SIGTERM on Windows which maps to TerminateProcess; kill child process tree via `taskkill /pid <pid> /T /F` as last resort after 5s grace) and clear model state to `"stopped (idle)"` while keeping `installed: true` on disk. Next request triggers lazy warm start (return `503 {warming:true, retryAfterMs}` or await server health `/health` up to 90s for cold load — for `grounding` callers prefer fast explicit `ensureReady()` so cascade can fall back to UIA/OCR/cloud while warming instead of blocking a live click for 30s).
- Kill child on service exit: register cleanup on manager `stop()` and `process.once("exit")` hook (best-effort sync kill) so `llama-server.exe` never outlives `codeSkydive.exe`.

## 6. MAI-UI-2B client and coordinate handling (`src/local/maiui-client.js`)

- **v2.1 Official Grounding Truth** (verified directly from `Tongyi-MAI/MAI-UI` official `MAI-UI/src/prompt.py` and `MAI-UI/evaluation/grounding/eval_server.py`, plus `preprocessor_config.json` of `Tongyi-MAI/MAI-UI-2B`):
  - Architecture: `model_type=qwen3_vl`, `architectures=["Qwen3VLForConditionalGeneration"]`, `Qwen3VLProcessor` (`patch_size=16`, `merge_size=2` -> **`IMAGE_FACTOR=32`**, not 28; preprocessor `size.shortest_edge=65536`, `size.longest_edge=16777216`).
  - **Official grounding mode (`mode:"grounding"`, default for MAI-UI) outputs `<grounding_think>...</grounding_think>` then `<answer>{"coordinate": [x,y]}</answer>` in `message.content` — NOT `<tool_call>` — and `[x,y]` is `norm1000` (`0..1000`)**, mapped `abs_x = x/1000*origW`, `abs_y = y/1000*origH`.
  - Official request body (`mode:"grounding"`):
    - **NO `tools`, NO `tool_choice` fields.** `temperature: 0`, `max_tokens: 256` (overrides `generation_config.json` sampling defaults `0.7/0.8/20`).
    - `system` message content `[{ type: "text", text: SYSTEM_PROMPT }]` where `SYSTEM_PROMPT` is exact official text: `"You are a GUI grounding agent. \n## Task\nGiven a screenshot and the user's grounding instruction. Your task is to accurately locate a UI element based on the user's instructions.\nFirst, you should carefully examine the screenshot and analyze the user's instructions,  translate the user's instruction into a effective reasoning process, and then provide the final coordinate.\n## Output Format\nReturn a json object with a reasoning process in <grounding_think></grounding_think> tags, a [x,y] format coordinate within <answer></answer> XML tags:\n<grounding_think>...</grounding_think>\n<answer>\n{\"coordinate\": [x,y]}\n</answer>\n## Input instruction\n"`.
    - `user` message content order **text first, image second**: `[{ type: "text", text: instruction + "\n" }, { type: "image_url", image_url: { url: imageDataUrl } }]` (`chat_template.jinja` natively matches `image_url`).
  - Response parsing (`mode:"grounding"`): extract `<answer>([\s\S]*?)</answer>` first -> parse JSON `coordinate` or regex `/\[\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*\]/` **inside `<answer>` only** (never grab the first bracket in `grounding_think` reasoning text). Fallback if no `<answer>` tag: last bracket pair in content. Return `{ point: {x: x/1000*origW, y: y/1000*origH}, convention: "norm1000", raw }`.
  - Optional official client pre-resize (`eval_server.py` `smart_resize(h, w, factor=32, min_pixels=1024, max_pixels=6553600)`) is resolution-independent under `norm1000`; if resizing client-side, map `x/1000` onto original crop `origW/origH` (never stretch aspect ratio, keep exact linear scale). Default: send PNG crop of active window (`scopeRect`) directly.
  - Secondary fallback `mode:"tools"` (only for user-configured custom local OpenAI-compatible endpoints that are not MAI-UI): supports `message.tool_calls` and `<tool_call>` tags, unpacking `parsed.arguments ?? parsed` (and parsing `arguments` again if it is a JSON string) and accepting `coordinate`/`point`/`start_box`/`bbox`. Never default MAI-UI itself to `tools` mode.
  - Official ScreenSpot-Pro numbers (README 2026-01-13): latest checkpoint 2B = **57.4% without zoom-in**; 32B = 67.9% without zoom / 73.5% with zoom (tech report earlier 2B = 62.8% with zoom-in). Card copy must label 2B numbers honestly and never claim 73.5%.
  - Integration smoke gate (Task #8, requires user approval for 1.48 GB download): run real `llama-server` with `MAI-UI-2B` Q4_K_M + Q8_0 mmproj on deterministic synthetic buttons at known pixel coords and real Windows app buttons; verify `<answer>` `norm1000` mapping accuracy, latency (ms) and VRAM. Record results; if GGUF chat template breaks `<answer>` format, disable `recommended` badge and document.

## 7. Built-in 0-download local perception & verification (`src/local/*`)

All of Section 7 works with ZERO model downloads and ZERO network calls.

1. `perceive.js` (`perceiveLocally({ app, scopeRect, frame, uia, ocr })` via injected fns):
   - Pulls fresh frame from native bridge (Lane 2 persistent WGC session pool makes this ms-level; pass `annotate:false`, `crop` when `scopeRect` given, request `capture_id` and `sig`).
   - Merges UIA control rects + local WinRT OCR boxes into one `LocalTargetList` `{id, text, role, box:[x0,y0,x1,y1] (screen coords), center, source}` with `capture_id`, `scopeRect`, `imageW/H`, `capturedAt`. Deduplicates overlapping UIA/OCR boxes (IoU >0.6, keep UIA role).
2. `text-match.js` (`matchLocalText(target, localTargets, opts)`):
   - Normalizes case, whitespace, punctuation. Supports exact match (score 1.0), prefix/word-boundary contains (0.85-0.95), normalized Levenshtein similarity (0.6-0.85). Penalize role mismatch slightly when target says "button/按钮" or "menu/菜单".
   - Spatial hints parsed locally (both English and Chinese): `top-right`/`右上角`, `top-left`/`左上角`, `bottom-right`/`右下角`, `bottom-left`/`左下角`, `left`/`左边`, `right`/`右边`, `center`/`中间` -> reweight candidates in that screen quadrant/band and break ties deterministically.
   - Return `{hit, score, runnerUpScore, ambiguous, candidates}` — treat as **unambiguous local hit** ONLY when `score >= 0.9` and `score - runnerUpScore >= 0.15` (and runner-up not inside same logical button box). Ambiguous -> return candidates to cascade rather than guessing. Zero model calls.
3. `privacy-guard.js` (`inspectPrivacy({ uiaFocused, windowTitle, processName })`):
   - Pure local check, runs BEFORE any screenshot is sent to ANY remote/cloud URL (including cloud planner and remote VLM grounding!).
   - Blocks cloud upload when UIA focused element reports `IsPassword` (native property — never asks a model!), or foreground process is a known password manager (`1Password`, `Bitwarden`, `KeePass`, `LastPass`, `KeePassXC`, `Enpass`, `WindowsSecurityAccountBroker` credential dialogs) or title contains credential patterns (`sign in with password`, `password required`, `输入密码`, `輸入密碼`, `解锁`, `解鎖`).
   - Returns `{blocked: boolean, reason: string, sensitiveWindows: [...]}`. When `blocked` in `cloud-plan-local-perceive` or `dcc-hybrid`: do NOT send screenshot; try local UIA-only action without screenshot or pause and ask user ("Password/sensitive screen detected — screenshots stay local. Continue with local-only or handle manually?"). This must have unit tests proving `fetch`/planner HTTP spy is never called on password screens.

4. `verify.js` (`verifyClickOutcome(before, after, expected)` via injected fns):
   - Compares `sig` (576-byte window luma signature from Lane 2) / `changedRatio` pixel diff + UIA focus/value changes + optional target disappearance (if click was on a menu button expected to open/close).
   - Returns `{progress: "changed"|"unchanged"|"unknown", expectedMet: boolean|null, signalDetail}`.

5. `zoom-in.js` (`localZoomInLadder(target, ctx)`):
   - The paper's own **adaptive zoom-in** boosts MAI-UI-2B on weak fine-grained classes (e.g. OSWorld-G Fine-grained Manipulation 40.3% -> 44.3%, overall 52.0% -> 55.9%). Implement deterministic local crop ladder before escalating:
     - Step 0: local UIA/OCR unambiguous match (`matchLocalText`).
     - Step 1: local text match with fuzzy threshold >=0.78 inside `scopeRect` (0 model calls).
     - Step 2 (only if `MAI-UI-2B` installed and enabled): crop window region around best approximate context (or centered on `scopeRect` at 1x resolution without stretching), send **cropped image + crop-offset prompt** to local `MAI-UI-2B` with greedy decoding, map point back via `cropOriginX/Y` and pixel scale. **Never stretch aspect ratio**; map linearly from actual `content_width/height` and `content_offset` returned by `frame` (respect Lane 2 frame metadata — never use stale global `lastSize`).
     - Step 3: local verification (`verifyClickOutcome`) after execution. If `unchanged` and no expected UI change after 2 tries with same target and delta <6 px, trigger `futility` signal — never blind-click 66 times.

6. `convention-ruler.js` (`calibrateConvention({ modelKey, kind: "local"|"cloud", askPoint })`):
   - Generates locally (in pure JS/Rust-free PNG — use a minimal uncompressed/zlib PNG encoder via `node:zlib` deflateSync, ~45 lines, NO canvas dependency) a clean **1280x800** image with high-contrast crosshair markers and distinct labels at 5 known normalized positions (e.g. `(0.15,0.22)`, `(0.82,0.18)`, `(0.50,0.50)`, `(0.24,0.81)`, `(0.86,0.77)` — keep >=3 test points separated from calibration points: 2 for fit/check, remaining held out for validation!).
   - Asks `askPoint(imageDataUrl, labelPrompt)` for 4 marker labels (respect held-out validation: calibrate mapping on 2-3 points, verify error on held-out point(s)).
   - Evaluates candidate conventions on predicted `(x,y)` numbers:
     - `norm1`: `px = x*W, py = y*H` (if values in [0,1.5])
     - `norm1000`: `px = x/1000*W, py = y/1000*H`
     - `grid1920x1080`: `px = x/1920*W, py = y/1080*H`
     - `pixels`: `px = x, py = y` (raw image content width/height)
     - `smartResizePixels`: compute `smart_resize` from model's preprocessor config (Qwen3-VL / MAI-UI: `IMAGE_FACTOR=32`, `MIN_PIXELS=65536`, `MAX_PIXELS=16777216`, `MAX_RATIO=200`; Qwen2.5-VL: factor 28) and map `px = x/newW*W, py = y/newH*H`.
   - **Candidate deduplication before scoring**: collapse conventions whose `fromModel` outputs on markers A–E differ from an already-kept convention by `< 4px` pairwise mean (prefer canonical `"pixels"` first when tied within 4px). At 1280×800 under factor 32 `smartResizePixels` equals `pixels` (both exact multiples of 32); on any tied/aliased candidate return canonical `pixels` and mark convention equivalence so callers never branch on alias names.
   - Picks candidate with lowest median absolute pixel error (train A,B,C) and verifies held-out D,E. Accepts only if **median error <= 4% of min(W,H)** and held-out median error also <= 6%; otherwise returns `{ok:false, reason}` so caller falls back to UIA/OCR box validation (never clicks an uncalibrated point blindly).
   - Cache key: `${modelKey}::${promptTemplateHash}::${W}x${H}` persisted into `%LOCALAPPDATA%\codeSkydive\grounding-calibration.json` in sibling top-level `conventions` map (preserving Lane 5's `providers` and `models` maps untouched), calling `mkdirSync(dirname(cacheFile), { recursive: true })` before `writeFileAtomic`.
   - Local models (`kind:"local"`) call local `llama-server` directly (0 cloud API). Cloud models (`kind:"cloud"`) called ONLY by Main integration runner with hard counter <=6 calls, recorded in `overhaul-api-ledger.json` (total ledger across all tests + probes + calibration must stay **<=30**).

## 8. DCC planner/monitor (`src/local/dcc.js`) and local replay cache (`replay-cache.js`)

- `createDccPolicy({ getMode, perceive, verify, privacyCheck, localGround, cloudPlan, log })`:
  - Exposes `beforeCloudRequest({ scopeRect, instruction, planContext })`: runs `privacyCheck` -> if blocked, returns `{allowCloud:false, reason, localActionOnly:true}`.
  - Exposes `wrapTurnPlan(planResult)` / `afterAction(action, beforeSnap, afterSnap)`:
    - In `dcc-hybrid`: execute local grounding + click first when `matchLocalText` is unambiguous (even if cloud planner gave a pixel coordinate — verify cloud's point is inside matching local UIA/OCR control rect, and **snap to local UIA/OCR element center** when cloud point is within/near control bounds, a classic UIA center-snap precision boost!).
    - Local monitor on failure signals: `progress === "unchanged"` for 2 consecutive identical action signatures, UIA state contradicting expected result, or repeated text input not changing field value -> run local recovery ladder (re-perceive fresh `capture_id`, local zoom-in match, retry up to 2 distinct strategies). Only if ladder exhausts AND `privacyCheck` allows cloud: build compact `Error Summary` (<=600 chars: failed action JSON, last local verification result, last 3 distinct steps tried, current focused control label/role, expected vs observed state) and attach with at most **1 fresh local-window screenshot** (never full multi-monitor desktop unless target spans monitors) to cloud planner.
    - In `local-only`: never call `cloudPlan` under any condition (unit test asserts `cloudPlan` spy call count === 0 across normal, stuck, and password scenarios). If stuck after 2 local strategies, return `{askUser: true, reason}` so `loop.js` pauses cleanly.
- `replay-cache.js` (OpenAdapt-inspired, anchored + verified, NEVER blind replay):
  - Optional local cache (in `stateDir()/replay-cache.json`, opt-in via settings `replayCacheEnabled` default **false** for external users until tested) keyed by normalized `(instructionHash, appExe, windowTitlePattern, anchorFingerprint)`.
  - On hit: re-verify **live UIA element identity/label/rect** (if UIA present) + `privacyCheck` clean + pixel signature similarity before clicking stored point. Click -> immediately run `verifyClickOutcome`. Any mismatch -> halt cache, delete bad entry, fall through to normal local/cloud planning (`halt-learn` style safety, no blind trajectory replay).

## 9. Settings UI (`LocalAIPane.cs`) and `LocalAiStrings.cs`

- Reuse the visual style and interaction pattern of the existing voice model download settings page (X-ASR cards, progress bars, install/cancel/remove buttons — read `Settings/VoicePane*.cs` read-only for layout conventions and API helper patterns; Lane 6 owns `VoicePane*`, do not edit them).
- Sections:
  1. **Planning & privacy mode**: 3 radio cards (`dcc-hybrid` default — title + subtitle explaining cloud plans, local perceives/self-corrects, sensitive screens never upload; `cloud-plan-local-perceive`; `local-only` — zero screenshots leave this PC). Saved via `GET|POST /local-packs/settings`.
  2. **On-demand local model card**: `MAI-UI-2B Local Brain` card with badges (`Recommended`, `中/EN`, `Lightweight`), exact download size (`~1.48 GB` model + runtime shown separately), estimated VRAM (`~2.5-3.5 GB`), license badge (`Apache-2.0 upstream`) + clickable upstream model card link, download progress bar with MB/GB downloaded, speed, ETA, state text, buttons: `Install` / `Pause` / `Resume` / `Remove (frees X GB)` (remove asks confirmation).
  3. **Shared runtime row**: `Local inference runtime (llama.cpp, MIT)` status (`Installed` version + backend CUDA/Vulkan/CPU, or `Not installed — downloads automatically with model`), `Remove runtime` button.
  4. **Storage & network**: storage path text box + folder picker/browse button (default `%LOCALAPPDATA%\codeSkydive\modelpacks`), free disk space label, mirror mode selector (`Auto (fastest reachable)` default / `Official sources first` / `China mirrors first`), idle VRAM release selector (`10 minutes` default / `5` / `30` / `Never`), toggles for `Use local model for grounding` and `Use local model as DCC local monitor` (disabled until pack `installed`).
  5. **Advanced (collapsed)**: custom local OpenAI-compatible endpoint URL (for power users who run their own local model server; clearly labeled optional, empty by default), replay cache toggle (off by default), button `Calibrate local model coordinates` (runs local ruler calibration on installed local model with progress, 0 cloud API).
- Poll `/local-packs` every 1000 ms ONLY while page is visible and any pack/runtime `state === "downloading"` (or during warm-up); stop polling on page unload (`Unloaded` event) so settings page never wastes CPU when closed.
- All user-visible strings in `LocalAiStrings.cs` for en-US, zh-Hans, and zh-Hant (Taiwan wording: 滑鼠, 鍵盤, 視窗, 螢幕, 應用程式, 語音播報). Follow code-behind WinUI patterns used in project (no XAML compiler surprises if project builds code-only panes — verify `Settings/VoicePane*.cs` style and match it).

## 10. HTTP routes (`src/modelpacks/routes.js` — mounted at `/local-packs` by Main)

- Signature `export async function localPacksRoute(req, res, url)` (self-contained manager singleton created lazily from config/stateDir).
- Same origin protection as `src/agent/http.js`: reject `req.headers.origin` with `403`, reject non-`application/json` POST with `415`. (Master-token auth already enforced upstream in `src/http.js`.)
- Routes:
  - `GET /local-packs` -> `200 manager.list()` (read-only GET allowed before POST guard).
  - `POST /local-packs/install` `{id}` (`id` must be `"local-maiui-2b"` or `"runtime-llama"`, else 400) -> `{ok:true, state}`.
  - `POST /local-packs/cancel` `{id}` -> `{ok:true}` (pauses download keeping `.part`).
  - `POST /local-packs/remove` `{id, includeRuntime?}` -> `{ok:true, freedBytes}`.
  - `GET /local-packs/settings` and `POST /local-packs/settings` -> validated fields `{storageDir, mirrorMode: "auto"|"official"|"china", idleMinutes: 0|5|10|30, mode: "dcc-hybrid"|"cloud-plan-local-perceive"|"local-only", enableLocalGrounding: bool, enableLocalMonitor: bool, replayCacheEnabled: bool, customLocalBaseUrl: string, customLocalApiKey?: never stored in plain text if cloud-grade secret — for loopback local custom URL allow non-secret or store via existing key store if trivial, otherwise loopback-only no key}`. Validate `storageDir` is absolute local path on fixed drive and `mirrorMode`/`mode` enums; return 400 on invalid input.

## 11. Testing & acceptance gates

1. **Unit tests (subagent, NO real API keys, NO multi-GB downloads in tests)**:
   - `node --test test/local-*.test.js` all green using local `http.createServer` on port `127.0.0.1:0` serving fake small byte ranges to test:
     - `.part` resume appends only on 206 and truncates cleanly on 200;
     - stall/mirror switch preserves `.part` and resumes from next URL;
     - SHA-256 mismatch deletes `.part` and never renames to final;
     - user cancel aborts promptly without switching mirror;
     - `storageDir` free-space guard blocks when disk free insufficient (mock `statfs`).
   - `privacy-guard`: password UIA element / password manager process / credential window title all block cloud calls; spy planner never called.
   - `text-match`: Chinese & English targets with quadrant hints (`右上角`, `top-right`), ambiguous two identical "OK" buttons -> `ambiguous:true` and NO auto-pick.
   - `convention-ruler`: synthetic fake model responses in `norm1`, `norm1000`, `grid1920x1080`, `pixels`, `smartResizePixels` -> all 5 detected with 0 px theoretical error on clean input; noisy responses >6% error rejected (`ok:false`).
   - `dcc`: default mode is `dcc-hybrid`; `local-only` makes 0 cloud calls on stuck screens; DCC escalation includes compact Error Summary <=600 chars and skips screenshot when privacy blocked.
   - `llama-server` lifecycle: unit test with fake executable Node script sleeping until killed -> starts on random loopback port with `--api-key`, idle timer stops process and releases port, `stop()` cleans child.
   - File line check: every new JS and C# file <=300 lines (aim <=200).
2. **Integration smoke (Main Task #8 after user approves download or in isolated integration with explicit download budget)**:
   - Model weight download is ~1.48 GB (+ llama runtime zip) and happens on user machine — **Main must ask/confirm with user before triggering the ~1.5 GB real download** (or run integration download explicitly once user says go). Do not silently download multi-GB weights during background lane work.
   - Once downloaded (into isolated `%TEMP%` test dir or real `modelpacks` dir): verify SHA-256 matches pinned values, launch `llama-server` on RTX 5070, record cold start seconds, warm request latency ms, VRAM MiB via `nvidia-smi`, synthetic button grounding hit rate before/after convention calibration and before/after zoom-in crop.
3. **Offline / local perception acceptance (0 API)**:
   - Block remote endpoints (in test harness route all non-loopback fetch to throw): local `perceiveLocally`, `matchLocalText`, `privacyCheck`, `verifyClickOutcome` still work end-to-end and drive local UIA/OCR target resolution.
4. **High-intensity real physical mouse acceptance (integrated with `docs/windows-overhaul-testing.md`)**:
   - Existing strict physical mouse rules apply unchanged (`GetCursorPos` assertions, `via:"send-input"`, `ParentProcessId == explorer.exe` for launched apps, FIFO `src/live-queue.js`, zero synthetic direct DOM/command cheating).
   - Add DCC-specific scenario: run calculator >=100 arithmetic clicks with `mode:"dcc-hybrid"` and `local-only` (with MAI-UI-2B pack installed for `local-only`), verifying local monitor catches induced misses (e.g., injected modal popup) and self-corrects locally without unbounded retries. Track cloud calls per 100 actions in `dcc-hybrid` and report real reduction percentage (target >=40% cloud call reduction inspired by MAI-UI paper's 42.7%, measured honestly — never fabricate).
5. **Package build acceptance (Main, isolated dir, running app untouched)**:
   - Build into isolated `-OutDir` after fixing `package.ps1`; confirm `better_sqlite3.node` exists in staged `node_modules`, staged `runtime\node.exe` runs `SELECT 1` sqlite smoke test, ISCC produces installer, read exact compressed `size` from `windows.json` and report honestly (target <=150 MB, state real measured number even if e.g. 130-170 MB). Never run `build.ps1 -Clean` on the directory of the running `codeSkydive.exe`.
