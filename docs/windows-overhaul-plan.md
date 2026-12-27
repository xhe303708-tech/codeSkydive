# Windows Experience Overhaul — Locked Blueprint and Cross-Agent Contracts

Date: 2026-12-25. Repository root: `codeSkydive-main` (project is `codeSkydive` / codeSkydive, `AGENTS.md` applies).
This document is the **binding specification** for the 10 parallel implementation lanes and the integration coordinator. Every lane must read this file and `AGENTS.md` before writing code, stay inside its exclusive file set, and implement the exact cross-lane signatures below.

## 1. User-approved decisions (final, do not re-litigate)

| Decision | Locked choice |
|---|---|
| 1. Input route | **A — Three-channel fusion**: browser CDP/DOM when available (opportunistic, never force-restart user browser), UIA for verification & live element centre, and **foreground persistent-focus + physical `SendInput`** as the universal desktop mouse/keyboard path. Background `PostMessage` only on explicit `route:"background"` and marked `unverifiable`. |
| 2. Visual grounding | **A — Screenshot three-piece kit + cascade zoom**: 0–1000 outer rulers + SoM `#ID` badges + magenta `⊕` crosshair on the model-bound frame; ScreenSeekeR-style coarse point -> local `crop` magnified second-stage localization. Plus offline synthetic `convention` auto-calibration and `captureId` token binding. |
| 3. API protocol | **A — Auto-probe + smart routing**: probe `/v1/responses`, native computer tool (`type:"computer"` and fallback `"computer_use_preview"`, model `gpt-6.2-sol` when native), and streaming SSE. Self-contained computer-tool client with automatic fallback to function tools + annotated frames on Chat Completions or Responses. Must work without depending on untracked WIP files from another tab. |
| 4. TTS voice output | **A — All three engines, user-switchable**: (1) WinRT `SpeechSynthesizer` local system voice (zero download, instant fallback), (2) local neural TTS via the already-installed `sherpa-onnx 2.0.4` runtime's built-in `OfflineTts` (`node_modules\sherpa-onnx-node\non-streaming-tts.js`) in a persistent worker, downloadable bilingual model presets, (3) API `/v1/audio/speech` cloud voice with capability probe & safe fallback. Separate "Speech recognition (you speak)" and "Voice output (it speaks)" UI sections. Default speak mode: final replies, confirmation prompts, errors (`final`). Barge-in on user speech or `Esc`. |
| 5. HUD material | **A — Default native DWM rounded corners + Acrylic/Mica**, liquid glass retained as switchable skin (`acrylic` default, `mica`, `liquid`, `flat`). Eliminate GDI `SetWindowRgn` staircase clipping and 33 ms magnifier loop in default mode. Lock `HudScale` to `1.0` (ignore saved `0.9`). |
| 6. Execution pacing | **A — Adaptive fast/slow dual mode**: small safe batches for keyboard text entry / scrolling; pixel/luma change feedback after mouse clicks; automatic review round with crosshair when zero visual change; hard circuit breaker on ineffective action bursts. |
| 7. System admin permission | **A — Manual UI toggle + on-demand UAC**: explicit user switch in Settings and permission card launches an elevated native input helper via `ShellExecute` `runas` (user personally approves UAC). Never persist or silently auto-elevate on startup. Switch back to normal anytime (stops elevated helper). |
| 8. Training / research scope | **A — Dataset + benchmark + QLoRA scripts delivered, no GPU training run now**: UIA+OCR read-only collector, synthetic multi-DPI/multilingual target generator, ScreenSpot-style evaluator, SFT JSONL exporter, RTX 5070 12 GB (2B/3B 4-bit) QLoRA config/scripts, English research report in `docs/research/`. |
| Permission UX | **Three-tier user-selectable menu matching the reference screenshot** in both HUD dropdown and Settings permission page: `Always ask` / `Confirm as needed` / `Allow all`, each with icon + title + one-line subtitle + selected checkmark. Default selected: **`ask-risky` (`按需确认`)**. User can switch live anytime without restart. |

Permission menu exact labels (use verbatim):

| `mode` value | Simplified Chinese title / subtitle | Traditional Chinese (Taiwan) title / subtitle | English title / subtitle |
|---|---|---|---|
| `always-ask` | `始终询问` / `在电脑上操作鼠标键盘或打开应用前询问` | `一律詢問` / `在電腦上操作滑鼠鍵盤或開啟應用程式前詢問` | `Always ask` / `Ask before controlling the mouse, keyboard, or opening apps` |
| `ask-risky` (default) | `按需确认` / `只针对有风险的操作进行询问` | `按需確認` / `僅針對有風險的操作進行詢問` | `Confirm as needed` / `Only ask for actions with elevated risk` |
| `allow-all` | `全部允许` / `允许模型自主完成桌面操作` | `全部允許` / `允許模型自主完成桌面操作` | `Allow all` / `Let the model complete desktop tasks autonomously` |

Two permission layers must be clearly labelled in UI so users do not confuse them:
- **Operation confirmation policy** (`execution-permission.json`, three-tier menu): whether the agent asks before acting.
- **Windows integrity level** (`admin-control.json`, Normal vs Admin control toggle): whether Windows allows the helper to touch elevated apps.
Non-bypassable floor in ALL modes: never read or auto-fill password fields (`IsPassword`); UAC secure desktop can only be clicked by the human; `Esc` and large physical mouse movement immediately stop the agent.

## 2. Non-negotiable rules (every lane)

1. **Do not commit to git.** Never run `git reset`, `git checkout -- <file>`, `git stash`, `git clean`, or revert any file. Never commit secrets (`provider-keys.json`) or print API keys.
2. **Protected files from another active tab — NEVER read-and-overwrite, never edit at all.** The integration coordinator will handle the tiny seam hooks if needed. These exact 32 files are off-limits to ALL subagents:
   - Modified in worktree:
     - `app-win/src/codeSkydive.Win/Settings/ModelPane.cs`
     - `app-win/src/codeSkydive.Win/Settings/RelayDialog.cs`
     - `app-win/src/codeSkydive.Win/Settings/RelayModelPicker.cs`
     - `app-win/src/codeSkydive.Win/Settings/RelayPane.cs`
     - `app-win/src/codeSkydive.Win/Settings/RelayParts.cs`
     - `app-win/src/codeSkydive.Win/Shell/ConfigStore.cs`
     - `app-win/src/codeSkydive.Win/Shell/RelayClient.cs`
     - `app-win/src/codeSkydive.Win/Strings/en-US/Resources.resw`
     - `app-win/src/codeSkydive.Win/Strings/zh-Hans/Resources.resw`
     - `app-win/src/codeSkydive.Win/Strings/zh-Hant/Resources.resw`
     - `src/agent/chat.js`, `src/agent/settings.js`, `src/config.js`, `src/discovery/catalog-providers.js`, `src/provider-models.js`, `src/provider-ops.js`, `src/provider-test.js`, `src/providers.js`, `src/relay/transport.js`, `src/vision/provider.js`
   - Untracked in worktree:
     - `app-win/src/codeSkydive.Win/Settings/AppFormControls.cs`
     - `app-win/src/codeSkydive.Win/Settings/MacInlinePicker.cs`
     - `app-win/src/codeSkydive.Win/Settings/RelayDialog.Catalog.cs`
     - `app-win/src/codeSkydive.Win/Settings/RelayDialog.Tests.cs`
     - `src/agent/chat-nonstream.js`, `src/provider-vision-test.js`
     - `src/relay/gemini-request.js`, `src/relay/gemini-response.js`, `src/relay/responses-request.js`, `src/relay/responses-response.js`
     - `test/provider-catalog.test.js`, `test/wire-formats.test.js`
   - **Never statically `import` new symbols from protected WIP files** (especially untracked `src/relay/*.js` or `chat-nonstream.js` — they may not even exist at HEAD or exports may be half-edited). Do dynamic `try { await import(...) } catch {}` only, with full self-contained fallback.
   - `npm test` executes `test/*.test.js` including other-tab untracked tests: if those two tests fail, report them separately as pre-existing other-tab state; never edit them.
3. **Localization & UI strings**: Do NOT edit any `.resw` files (all three are protected). New UI strings use lane-owned C# dictionaries: `Strings/OverhaulStrings.cs` (owned by Lane 8) and `Strings/TtsStrings.cs` (owned by Lane 6), keyed by `CultureInfo.CurrentUICulture` (`zh-Hant` Taiwan wording: 滑鼠/鍵盤/視窗/螢幕/應用程式/語音播報/辨識). Code comments, identifiers, log messages, docs: **English** (public open-source project). Never copy OpenAI icons, assets, or exact visual branding.
4. **File size limit**: target <= 200 lines, **hard limit <= 300 lines** per source file (`.rs`, `.js`, `.cs`). Split new logic into small focused modules. Check line counts before finishing (`(Get-Content path).Count`).
5. **API quota**: Subagents must **NEVER** make real external API calls with the user's API key. Unit/integration tests use fake providers or local HTTP servers on port `0`. Only the **Coordinator** may run real API probes/calibration after integration, with a hard global cap of **30 requests** total, logging every request (endpoint, model, status, tokens) to `<stateDir>/overhaul-api-ledger.json`.
6. **Live tests & user safety**: The user is actively using this PC. Subagents must not click, type into, or focus the user's existing personal windows. For local unit tests use fakes/temp dirs/port 0. Live desktop tests are run **only by the Coordinator** after integration, and only against a freshly launched dedicated Calculator, Notepad, or a local test HTML page, coordinated through `codeskydive queue` if applicable on Windows (see `src/live-queue.js`; `AGENTS.md` live-queue rules apply). Never test on payment pages, chat apps, email, file deletion, or system settings. Always call `reset()` on executors at test end (`turn_ended`, `js_reset`).
7. **Build isolation & locks**:
   - `cargo` is at `cargo` (v1.98.1).
   - Running `codeskydive-native.exe` (user's session) locks `native-win\target\release\codeskydive-native.exe`. To compile/test, **use a separate target dir** `%TEMP%\osd-overhaul-build\native-target` via `CARGO_TARGET_DIR` and use a **global Cargo mutex lock** by wrapping cargo invocations in a PowerShell lock script or named mutex (only one lane compiles Rust at a time). Do not kill the user's running helper.
   - `dotnet` SDK `10.0.405` is on PATH. Running `codeSkydive.exe` is running from `app-win\src\codeSkydive.Win\bin\Release\net10.0-windows10.0.26100.0\win-x64\`. Build to an **isolated output** (`-o %TEMP%\osd-overhaul-build\winui-laneN` with `-p:UseArtifactsOutput=false` or `--artifacts-path` under Temp) and serialize builds with a mutex so parallel lanes never clash on `obj/`. Note: shared `obj/` can still clash if `-o` alone doesn't move intermediate output — pass `-p:BaseIntermediateOutputPath=%TEMP%\osd-obj\<lane>\` on the first restore or use a global build mutex while building into isolated `-o` dirs.
8. **Defensive cross-module calls**: Where consuming a method another lane adds (e.g., Lane 4 calling `x.observeFrame?.(...)`), guard with optional/fallback paths so unit tests with legacy fakes still pass. `npm test` must pass with fakes on port 0.

## 3. Verified root causes (context for lanes)

- **No voice in screenshot mode**: downloaded `X-ASR` model is an ASR (speech-to-text) model; `SpeechOutput.cs` + `HudModel.Speech.cs` only play live-video audio streams, planner replies are silent by design; earlier `tts.js` was removed upstream (issue #26).
- **Cannot click elevated apps (`permission: elevated (msedge.exe)`)**: on this machine `explorer.exe` and Edge main window run at High integrity (`0x3000`) while `codeSkydive.exe`, Node service and `codeskydive-native.exe` run at Medium (`0x2000`); UIPI blocks Medium -> High input. Helper is started by `src/platform/win32.js` `launchHelper` via plain `spawn` inheriting Medium. `RequirementsChecker.IsUsableIntegrity` already allows Medium and High.
- **Slow/broken open and helper ops**: `src/platform/win32.js` `openApp` spawns `powershell.exe -Command Start-Process ...` on foreground/URL opens and returns early on background opens without URL/file; generic alias `"browser"` reaches window lookup literally (`no running app or program named browser`). `src/executor/pen-win.js` spawns PowerShell `Add-Type` per call (`客户端没有所需的特权` privilege error, GBK mojibake).
- **UIA `0x80004005` errors**: `native.log` shows 5–11 `UIA: win32 0x80004005` per helper start right after 12 workers race; `router.rs` caches `uia: None` with lazy retry later. Standalone probe showed `CoCreateInstance(CUIAutomation8)` + cache request works; exact failing chain inside `Uia::new()` needs per-step error context and serialized first-init + lazy per-worker re-init (never permanently poison `self.uia`).
- **Coordinate contradiction & stale frame binding**: user config has `convention: "norm1000"`; `src/agent/loop.js` passes `norm: brain.convention === "norm1000yx"` -> `Shots.norm = false` -> `click` tool says "window screenshot pixels" while `locate_click` asks for 0–1000. `Shots` has no `norm1` and `toFrame` ignores nested `steps`. `src/executor/native.js` `measured()` uses mutable global `lastSize(app)` instead of the frame's exact size, and crops/`maxWidth` changes alter scale. `norm1000yx` swaps axes.
- **Blind 66-click failure**: trace `035517-...jsonl` (Calculator click request) executed 66 tool calls in 22 turns / 71.75s; 18–22 ms gaps, `state_ms:0`, `image_ms:0`, all `"ok: clicked (23 ms)"` (`unverifiable` counted as `ok`), `skipState` in `loop.js` queued same-app calls into blind promise chains.
- **Background focus theft**: `post_click` posts `WM_MOUSE*` to child HWND and returns `post-msg` immediately; `brief_focus` holds foreground only ~50–110 ms then restores old foreground, closing menus and stealing input focus.
- **HUD blur, jaggies, lag, drag snap-back**: `app-settings.json` has `HudScale: 0.9` -> `ScaleTransform(0.9)` bilinear resampling; `LiquidLayer.cs` uses GDI `CreateRoundRectRgn` + `SetWindowRgn` (1-bit, no AA); `DesktopFeed`/`MagnifierSource` copies magnified desktop at 33 ms and `LayoutUpdated` recomputes backdrop/masks; `HudWindow.BeginWindowDrag` calls `SendMessage(WM_NCLBUTTONDOWN, HTCAPTION, lParam=0)` inside XAML `DragStarted` while `placedX/placedY` never update, so `LayoutUpdated` snaps window back; `hud-placement.json` never created.

## 4. Global state files (shared between Node and WinUI C#)

Base directory on Windows: `platform.stateDir()` in Node = `%LOCALAPPDATA%\codeSkydive` (`src/platform/win32.js:16`), C# = `Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "codeSkydive")`.
Do **not** use `CODESKYDIVE_LOG_DIR` for these shared files (log dir can differ from state dir). Allow test override via explicit parameter or dedicated env var only in tests.

All JSON writes **atomic** (write `<file>.tmp.<pid>` then `File.Move(..., overwrite:true)` / rename). Readers tolerate missing or malformed files by returning defaults without throwing.

| File | Owner of schema | JSON schema and defaults |
|---|---|---|
| `execution-permission.json` | Lane 4 (Node) & Lane 8 (C#) | `{ "mode": "ask-risky", "updatedAt": 0 }`. `mode` in `["always-ask","ask-risky","allow-all"]`, invalid/missing -> `"ask-risky"`. `updatedAt` epoch ms. |
| `admin-control.json` | Lane 8 (C# writer) & Lane 3 (Node reader/health writer) | `{ "enabled": false, "pipe": "\\\\.\\pipe\\codeskydive-native-admin-<username>", "pid": 0, "startedAt": 0, "healthy": false, "integrity": "medium", "updatedAt": 0 }`. Never auto-set `enabled:true` on startup. Only C# explicit user toggle writes `enabled`/`pipe`/`pid`/`startedAt`; Node Lane 3 updates `healthy`, `integrity`, `updatedAt` after health checks (read-modify-write preserving user fields). |
| `grounding-calibration.json` | Lane 5 | `{ "providers": { "<providerId>/<model>": { "convention": "norm1000", "accuracy": 0.95, "samples": 8, "testedAt": 0 } } }`. |
| `tts-settings.json` | Lane 6 | `{ "engine": "auto", "voice": "", "rate": 1.0, "speakMode": "final", "modelId": "melo-zh-en", "speakApprovals": true }`. `engine` in `["auto","local","system","cloud"]`, `speakMode` in `["off","final","steps"]`. |
| `hud-appearance.json` | Lane 7 | `{ "material": "acrylic", "theme": "dark" }`. `material` in `["acrylic","mica","liquid","flat"]`, `theme` in `["dark","light"]`. |
| `hud-placement.json` | Lane 7 (existing `HudPlacement.cs` format) | Keep existing schema; write on drag move/release and expose lock flag (either `locked` bool field or separate `hud-lock.json` — Lane 7 chooses and documents, default unlocked `false`). |

## 5. Rust native helper pipe contracts (named pipe JSON lines)

`Req` is `serde_json::Map<String, Value>` (`args.rs`), so new fields are read with `req.get("...")` — **no struct changes needed**. `input::Reply` is `Result<Map<String, Value>, String>` (`input/mod.rs`), `router.rs` `OpResult` is `Result<serde_json::Value, OpError>`.

### 5.1 Cross-module compile contracts (must exist with EXACT signatures)

1. In `native-win/src/input/foreground.rs` (Lane 1), exported via `pub mod foreground;` in `input/mod.rs` (Lane 1):
   - `pub fn focus_session_op(req: &crate::win::args::Req) -> serde_json::Value`
     - Input keys: `"action"` (`"begin"` | `"touch"` | `"end"`), `"app"` (optional string), `"window"` (optional hwnd id integer, `"id"` also accepted), `"restore"` (optional bool, default true).
     - Behaviour: keeps global `OnceLock<Mutex<...>>` session state `{active, hwnd, prev_foreground, app}`. `"begin"` unminimizes if iconic (`ShowWindow(SW_RESTORE)`), brings target to foreground using reliable Win32 sequence (`AttachThreadInput` to foreground & target threads, `SetForegroundWindow`, `BringWindowToTop`, `SetActiveWindow`, `SwitchToThisWindow` fallback if needed), records `prev_foreground` **only when starting from inactive** (never overwrite `prev_foreground` with our own target on `"touch"`!). `"touch"` re-asserts foreground to session hwnd without changing `prev_foreground`. `"end"` clears session and restores `prev_foreground` only if `restore==true`, `prev_foreground` valid & visible & not the target itself. Idempotent. Never spawns PowerShell.
     - Return JSON: success `{"ok": true, "window": <isize>, "pid": <u32>, "foreground": <isize>, "previous_foreground": <isize|null>}`, failure `{"ok": false, "error": "<message>", "code": "not-found"|"invalid-args"|"permission"}`.
2. In `native-win/src/win/capture.rs` (Lane 2), public within crate:
   - `pub fn window_luma_sig(hwnd_raw: isize) -> Option<Vec<u8>>`
     - Captures window content (fastest reliable capture already in `capture.rs`, resized to 32×18) and returns 576 luma bytes (`0.299*r + 0.587*g + 0.114*b` rounded to `u8`). No PNG encoding. Used by both `frame` (`sig` field) and Lane 1's pre/post click verification. If window minimized/unavailable returns `None` (never blocks forever; bounded ~250 ms).
3. `input/mod.rs` (Lane 1) also exports physical input functions used by `router_input.rs` (both owned by Lane 1, internal contract):
   - `pub fn physical_click(win: &Win, sx: i32, sy: i32, button: &str, count: u32, modifiers: &[String]) -> Reply`
     - Screen coordinates `sx, sy` in physical pixels. Calls `SetCursorPos(sx, sy)` (or relative `SendInput` move so cursor actually travels — prefer `SetCursorPos` + verify `GetCursorPos`, fallback `SendInput` absolute mouse event with `MOUSEEVENTF_VIRTUALDESK` normalized to virtual screen bounds), small human-like settle (8–16 ms), `SendInput` mouse down/up (`count` clicks; interval 40–80 ms for double-click). Returns `via:"send-input"`, `point:[sx,sy]`. Never calls `brief_focus` or restores old foreground.
   - Keyboard: `SendInput` `KEYEVENTF_UNICODE` for Unicode text (`physical_type` with `method:"unicode"`), clipboard paste (`CF_UNICODETEXT` set -> `Ctrl+V` via `SendInput` -> restore prior clipboard text after >= 180 ms) for CJK or strings > 12 chars when `method:"auto"` or `"clipboard"`; skips virtual-key mapping failures. Never leaves modifiers stuck (`key_up` in Drop guard).
   - `mark` target resolution in `router_input.rs`: when `req["mark"]` present (or `target` object `{"mark": id}`), resolve mark ID against the last annotated frame's marks cached in `shared.rs` by Lane 2 (contract accessor below). Re-query live UIA bounding rect when mark has a cached UIA element pointer (`element_centre`), else use cached screen `center`; re-check target HWND still valid and window rect; execute physical click at that screen point.

### 5.2 Shared mark cache accessor (Lane 2 provides, Lane 1 calls — exact signature)

In `native-win/src/win/shared.rs` (Lane 2), add:
```rust
pub struct CachedMark {
    pub id: i64,
    pub bbox: [i32; 4],          // screen physical coords [x, y, w, h]
    pub center: (i32, i32),      // screen physical coords
    pub source: String,          // "uia" | "ocr"
}
pub fn last_marks(hwnd_raw: isize) -> Vec<CachedMark>; // returns clone of marks for latest annotated frame of this hwnd (empty if none)
```
(Lane 1 only needs `id`, `center` and `bbox` from `CachedMark`; UIA fresh-rect re-query in Lane 1 can use `ElementFromPoint` at `center` if `source=="uia"` to verify/find current element bounds without serializing COM pointers — simpler and thread-safe! Specify Lane 1 uses `Uia` element from `ElementFromPoint` at center or direct `uia` lookup to get fresh bounding rect when `source=="uia"`; if element not found or area 0, fall back to `center`.)

### 5.3 Op schemas (Lane 1 & Lane 2 implement, Lane 3 calls)

- **`op: "frame"`** (Lane 2): existing fields + optional:
  - `crop: [x, y, w, h]` — integer rect in **uncropped source window content pixels**. Applied to captured RGBA buffer before downscale (`max_width`) and before annotation. Clamped to image bounds; if empty/missing or invalid -> full frame. Returned `crop_origin` = `[actualCropX, actualCropY]` in uncropped source pixels, and `source_width`/`source_height` = **uncropped** captured image dimensions (for full frame `crop_origin = [0,0]`).
  - `annotate: { "rulers": bool, "som": bool, "crosshair": [x,y] | null, "max_marks": int (default 80) }` — omitted -> unannotated legacy behavior (`width == content_width`, `content_offset == [0,0]`).
  - `want_sig: bool` (default true when annotate present).
  - Coordinate mapping guarantees:
    - After crop + `max_width` fit, rendered **content image** has size `content_width × content_height` (content pixels).
    - Rulers (when `rulers:true`): pad **outer margin** `left = 44 px`, `top = 30 px` around rendered content with solid dark `#18191B` strip + light `#C8CDD3` tick lines & numeric labels `0, 100, ..., 1000` placed at exact content positions `44 + (i/1000)*content_width` (top strip) and `30 + (i/1000)*content_height` (left strip). Tick lines never overlap the interactive content interior except tiny 3 px tick marks. Reply `width = content_width + 44`, `height = content_height + 30`, `content_offset = [44, 30]`, `content_width`, `content_height` = inner content size.
    - SoM marks (`som:true`): combine UIA visible clickable/text elements + OCR text boxes from `ocr.rs`, filter out offscreen, width<4 or height<4, occluded (`WindowFromPoint` at center belongs to another hwnd top-level), and **`IsPassword` == true (never include password fields, names or values of password fields)**. Dedup by IoU > 0.6. Number sequentially `1..N` (up to `max_marks`). Badge drawn at top-left of each box (colored rounded tag with white/black high-contrast number) + colored outline, non-overlapping label placement.
    - `marks[]` entries in reply: `{"id": 1, "bbox": [x,y,w,h], "center": [cx,cy], "name": "...", "control_type": "...", "source": "uia"|"ocr"}`. `bbox` and `center` are in **rendered content pixel coordinates** (`0..content_width`, `0..content_height` — before outer ruler padding!). Cache screen-coord `CachedMark` list in `shared` via `last_marks(hwnd)` for `mark` clicks.
    - Crosshair (`annotate.crosshair: [x,y]`): input coordinates are **uncropped source content pixels**. Convert to rendered content coords (`(x - crop_origin_x) * content_width / crop_source_width`) and draw magenta `#FF2E93` `⊕` (ring radius 12 px + crosshair lines length 26 px + small centre dot) centred at that point on the content image. Reply echoes `"crosshair": [xInRenderedContentPx, yInRenderedContentPx]`.
  - Reply adds: `"capture_id": "<monotonic unique string>"`, `"content_width"`, `"content_height"`, `"content_offset": [left, top]`, `"source_width"`, `"source_height"`, `"crop_origin": [cx, cy]`, `"sig": [576 ints]`, `"marks": [...]` (only when som/annotate requested), `"window": {"x":..,"y":..,"width":..,"height":..}` (live DWM frame bounds). Existing fields (`png` base64, `width`, `height`, etc.) unchanged.

- **`op: "click"`** (Lane 1 via `router_input.rs`):
  - Existing `target` forms (`[x,y]`, UIA element index via existing `element` / `target` fields — keep backward compatible!) plus `mark: <int>` (top-level key), `route: "auto"|"physical"|"uia"|"background"` (default `"auto"`), `verify: bool` (default `true` for physical/auto), `size: {width, height}` (caller passes `{width: source_width, height: source_height}` matching `target` in uncropped source content pixels).
  - Scaling rule for point `target:[x,y]`: screen point = `liveWindowRect.x + round(x * liveWindowRect.width / size.width)` (same for y) where `liveWindowRect` is fresh DWM rect at click moment. Never use a global last-capture size inside native helper: always use `size` from the request, falling back to `frame_rect` size (`size_of` current behavior) if omitted.
  - Route behaviour on Windows:
    - `route: "background"` -> existing background `post` / `msaa` path; reply includes `"verified": false`, `"effect": "unknown"`, and note must state unverifiable.
    - `route: "uia"` -> UIA Invoke/SelectionItem pattern on resolved element if supported (note in reply via which pattern); if unsupported fall back to physical unless `route` explicitly strict.
    - `route: "auto"` (new default on Windows for point/mark clicks) -> **physical foreground**: ensure focus session active for target hwnd (call internal `foreground::ensure_for_click(hwnd)` — touches foreground without overwriting `prev_foreground`), then `physical_click`. Never calls `brief_focus` post-action restore.
    - `route: "physical"` -> same as auto's physical path without extra fallback to post messages.
  - Verification (`verify:true` on physical): sample `window_luma_sig` before click, click, poll at ~60 ms / ~150 ms / ~240 ms via `window_luma_sig`, compute `changed_ratio = cells(|a-b| > 12) / 576.0` (max over samples). `effect = "changed"` if `changed_ratio > 0.01` else `"unchanged"`; `verified = (effect == "changed")`. Return `ok: true` whenever input was sent (`via: "send-input"`) and include `"effect"`, `"changed_ratio"`, `"verified"`, `"point": [screenX, screenY]`, and `"note"` explaining unchanged effect so caller does not mistake `ok:true` for visual proof. Never fail the tool result solely because `effect == "unchanged"`.

- **`op: "type"`**: add `method: "auto"|"clipboard"|"unicode"` (default `"auto"`). Route `"auto"` / physical default uses clipboard paste for non-ASCII/CJK or length >= 12, `SendInput` Unicode otherwise (never `WM_CHAR` on physical route). Reply `via`: `"clipboard"` or `"unicode-sendinput"`, `"verified": false` (unless measured).

- **`op: "focus_session"`** (dispatched in `router.rs` Lane 2 -> `crate::input::foreground::focus_session_op(req)`): returns `Value` as specified in 5.1.

- **`op: "resolve"`** (Lane 2 in `win/apps.rs` / `router.rs`):
  - Input `{ "op":"resolve", "app": "..." }`. Handles generic aliases case-insensitively and in zh/en: `"browser"`, `"浏览器"`, `"瀏覽器"`, `"默认浏览器"`, `"預設瀏覽器"`, `"web browser"` -> read `HKCU\Software\Microsoft\Windows\Shell\Associations\UrlAssociations\https\UserChoice` `ProgId` (`MSEdgeHTM`, `ChromeHTML`, etc.) -> executable name (`msedge.exe` -> canonical `"msedge"`), find running process window or path. Map known friendly names to process exe names (calculator -> `ApplicationFrameHost`/CalculatorApp or `calc.exe` UWP AUMID via existing `launch.rs` UWP support — keep existing UWP handling in `apps.rs`/`launch.rs` and improve return info).
  - Reply `{"ok": true, "app": "<canonical app id or exe name>", "name": "<process/app name>", "pid": <u32|null>, "window": <hwnd|null>, "running": <bool>}`.

- **`op: "raise"`** (Lane 2): `{ "op":"raise", "app": "..." }` -> resolves via `resolve`, unminimizes, calls pure Win32 foreground bring-up (reuse `crate::input::foreground::focus_session_op` with `action:"begin"` or internal helper — no PowerShell), returns `{"ok": true, "app": "<canonical>", "name": "...", "pid": n, "window": hwndId}`.

- **`op: "open"`** (Lane 2 in `launch.rs` / `router.rs`): keep existing params; add `front: bool` (default `false` at native layer, Lane 3/4 pass `front:true` on Windows according to permission policy). Use native `ShellExecuteExW` (handles file associations, URLs, `shell:AppsFolder` UWP AUMIDs without PowerShell) or `CreateProcessW`; resolve launched PID -> wait up to 3 s for its main window (poll `EnumWindows` every 100 ms, UWP `ApplicationFrameHost` handled via AUMID window matching like `apps.rs` already does); if `front` true bring new window to foreground via Win32 (do not force restore previous window). Reply must include `"app": "<canonical app id usable in subsequent click/observe calls>"`, `"name"`, `"pid"` (actual app pid — for UWP resolve real child app pid via window, not just launcher), `"window"` (hwnd id if found), `"front"` bool.

- **`op: "hit_test"`** (Lane 2): `{ "op":"hit_test", "x": screenX, "y": screenY }` -> UIA `ElementFromPoint` (guard with `uia()` lazy retry) -> `{ "ok": true, "window": hwnd, "name": ..., "control_type": ..., "bbox": [x,y,w,h] }` (`bbox` screen coords; omit name/value if password element).

- **`op: "health"`** (Lane 2): existing reply + `"integrity": session::integrity_name(session::own_integrity())`, `"elevated": own_integrity() > 0x2000`, `"pid": std::process::id()`, `"pipe": current pipe path` (stored in module static by `mod.rs`).

- **UIA reliability** (Lane 2 in `uia.rs` and `router.rs` `uia()`):
  - Never store `self.uia = Some(...)` unless all steps of `Uia::new()` succeed. On failure return `OpError` and leave `self.uia = None` so next call retries (`uia()` lazy retry already exists — verify no other cache in `worker.rs` or `uia.rs` permanently disables UIA).
  - Root-cause the `0x80004005`: add step-specific context to every step in `Uia::new()` (COM apartment init `CoInitializeEx` — check existing code: workers must call `CoInitializeEx(None, COINIT_MULTITHREADED)` once per worker thread and tolerate `RPC_E_CHANGED_MODE` `0x80010106` by using `COINIT_APARTMENTTHREADED` fallback or record HRESULT; `CoCreateInstance(CUIAutomation8, None, CLSCTX_INPROC_SERVER)`; if `CUIAutomation8` fails fallback to `CUIAutomation`; `ControlViewCondition()` via `CreateTrueCondition` or `CreatePropertyCondition` for `IsControlElement=1` instead of `ControlViewCondition` failing when cache/property array uninitialized; wrap each `AddProperty` failure with property ID logged in `native.log` so exact failing step is visible). Serialize first-time UIA client factory creation per process with a global `OnceLock<Mutex<()>>` init lock so 12 threads never race first COM activation, and keep `Uia` instance per worker thread (COM pointer thread affinity: store per-thread UIA in thread-local `thread_local! { static UIA: RefCell<Option<Uia>> }` or ensure `router.uia()` only used on owning worker — inspect `worker.rs` thread pool routing; if jobs for same `Router` hop threads, prefer **thread-local UIA instance per worker thread** + COM `CoInitializeEx` per thread, rather than sharing a `&mut Uia` across threads without COM marshaling — cross-thread raw COM apartment violation is a classic cause of `0x80004005`!). Investigate `worker.rs` thread handoff: if `Router` is shared across threads and `Uia` COM pointers created on thread A are called on thread B, that directly causes `0x80004005`. Fix by per-thread `Uia` instances (`thread_local!` keyed cache per worker thread with lazy `Uia::new()` and retry on `0x80004005` by dropping & recreating once). Document what you find in your report.

- **CLI & pipe security** (Lane 2 in `win/mod.rs` and `win/pipe.rs`):
  - `mod.rs` `run()` parses `std::env::args()`: `--pipe <path>` overrides `CODESKYDIVE_NATIVE_SOCK` and default pipe; `--admin-elevated` enables admin pipe hardening via `pipe::set_admin_mode(true)`. Also store pipe path string in a static for `health` reply.
  - `pipe.rs`: `pub fn set_admin_mode(on: bool)` (module `AtomicBool`). In connection accept loop before serving requests, if `admin_mode` is true: call `GetNamedPipeClientProcessId` -> `OpenProcess` (limited query) -> `OpenProcessToken` -> query token user SID == server user SID AND token `TokenIntegrityLevel` RID >= `0x2000` (Medium). Reject Low integrity (`0x1000`) or untrusted user SIDs (close connection and log). This prevents sandboxed/low-IL processes from abusing an elevated helper.

## 6. Node service contracts

### 6.1 Lane 3 — Executor bridge (`src/executor/native.js`, `src/executor/native/*.js`, `src/executor/cdp-dom.js`, `src/executor/native/admin-channel.js`, `src/platform/win32.js`, `src/platform/win32-apps.js`, `src/state.js`, `src/screentext.js`, `src/executor/pen-win.js`, `src/engine.js`)

`Native` executor class in `src/executor/native.js` must expose (keep all existing methods & return shapes backward compatible):

- **App alias canonicalization**: internal `this.appAliases = new Map()` (lowercased input string -> canonical app string). Method `async resolveApp(app)` calls native `resolve` when unknown/generic (or always for `open_app` / first use), caches mapping, and returns `{app, pid, window, running, name}`. Every public method (`ax`, `frame`, `observeFrame`, `click`, `type`, `key`, `scroll`, `drag`, `raise`, `element`, `hitTest`) resolves `app` through cached alias / `resolve` **without** throwing when `resolve` returns running:false (fall back to original string so UIA/tests with fake apps still work — only call native `resolve` when helper supports `resolve` or on `open`/`raise`). Never let literal `"browser"` go to a window query without resolving default browser.

- **`async observeFrame(app, opts = {}) -> { png: Buffer, token: object|null }`**:
  - Calls native `frame` with `opts.maxWidth`, `opts.crop`, `opts.annotate`, `opts.wantSig` (default `true`).
  - `token` fields (all camelCase): `{ id: capture_id, app: canonicalApp, requestedApp: originalApp, window: reply.window, hwnd: reply.window?.id ?? reply.hwnd ?? null, width, height, contentWidth, contentHeight, contentOffset: content_offset, sourceWidth, sourceHeight, cropOrigin: crop_origin, cropSourceWidth: source_width_of_crop /* crop w or sourceWidth */, cropSourceHeight, marks: reply.marks || [], sig: reply.sig || null, ts: Date.now() }`.
  - Caches last few tokens per canonical app (`this.tokens` Map by `id` + `this.lastTokens` Map by canonical app, bounded to 8 per app). Never lets a later unrelated screenshot overwrite token `id` contents.
  - Keeps `async frame(app, opts)` returning `Buffer` PNG for legacy callers (internally calls `observeFrame` and returns `.png`); expose `async lastToken(app)` returning most recent token for canonical app (sync).

- **`async click(app, target, opts = {})`**:
  - Accepts `target`: `[x, y]` (in token/source content pixels — Lane 4 converts via `coords.js` to uncropped source content pixels and passes `opts.size = {width: sourceWidth, height: sourceHeight}` or `opts.token`), `{ mark: id }` or `opts.mark`, `{ element: idx }` / legacy element target, `{ x, y }`, string description (handled upstream or grounding fallback).
  - Binds exact `size` and `window` from `opts.token` / `tokenId` / `captureId` lookup (`this.tokens.get(opts.tokenId)` or `opts.token`) — **never** use mutable `lastSize(app)` when a token is given. Sends `mark` when mark click, `target` when point click, plus `route: opts.route || "auto"`, `verify: opts.verify !== false`, `size`, `window`.
  - Parses native reply into existing result shape plus `via`, `verified`, `effect` (`"changed"|"unchanged"|"unknown"`), `changedRatio` (`changed_ratio`), `point`, `note`. Ensure `effect:"unchanged"` on physical click returns `verified:false` so Lane 4 can react without crashing.

- **CDP opportunistic browser channel** (`src/executor/cdp-dom.js`, used inside Lane 3 bridge and exposed to Lane 4):
  - `export async function tryCdpAction(app, action, opts = {})` -> returns `null` when CDP endpoint/page for this browser isn't reachable within ~300 ms (no exceptions, never launches or restarts user's browser!). When reachable, supports `{kind:"click_ref", ref}` (resolves element via CDP `Runtime.evaluate` / `DOM` + `Input.dispatchMouseEvent` trusted mouse events at live quads centre), `{kind:"click_point", x, y}` (CSS px coordinates in viewport -> `Input.dispatchMouseEvent` mouseMoved/mousePressed/mouseReleased), `{kind:"type_text", text}` (`Input.insertText`), `{kind:"key", key}` (`Input.dispatchKeyEvent`). Reuse existing `src/executor/cdp.js` and `cdp-ws.js` helpers. Never let a CDP failure break the physical fallback.

- **`AdminChannel`** (`src/executor/native/admin-channel.js`):
  - `export function adminControlStatus()` -> reads `admin-control.json` -> `{enabled, pipe, healthy, integrity}`.
  - `Native` executor method `async activeAdminClient()` (or integrated routing): when `admin-control.json` `enabled === true` and `pipe` non-empty and target app/window requires elevation (or helper medium got `permission: elevated` on previous call), routes native pipe call to elevated pipe client (persistent `NativeClient` from `src/executor/native/client.js` constructed with elevated pipe path — read `client.js` constructor signature to reuse). On `permission: elevated` error on any `observe`/`click`/`type` while `admin-control` disabled: throw/return structured error code `"ELEVATED_TARGET"` with clear message including app name so HUD can display one-click "以管理员控制授权此操作" button.
  - Periodically (or per status call) health-checks elevated pipe with `op:"health"` and updates `healthy`/`integrity` in `admin-control.json` (preserving other keys atomically).

- **`open` & `raise` in `Native`**:
  - `async openApp(app, opts = {})` calls native `op:"open"` with `front: !!opts.front`, `url`/`file`/`path` as existing fields; caches alias from `opts.app` -> `reply.app`, returns `{app: reply.app, name, pid, window, front}`.
  - `async raise(app)` calls native `op:"raise"` and caches alias mapping, returns `{app: canonical, pid, window}`.
  - `async focusSession(app, action = "begin", opts = {})` -> native `op:"focus_session"` (`{action, app, window: opts.window, restore: opts.restore}`); `action:"touch"` on focus re-assert; on `action:"end"` pass `restore: opts.restore !== false`.

- **`src/platform/win32.js`**:
  - `openApp` / helper launch: stop spawning PowerShell for routine opens. Prefer launching via native helper `open` (or direct `child_process.spawn` detached with executable path / `cmd /c start`? Never use shell string injection — use `ShellExecuteEx` via native helper `open`, or `spawn` with exact executable & args array for exe paths and URLs only via native helper). Keep `launchHelper` spawning medium helper for default pipe; keep helper auto-start robust and never kill user's running helper from unit tests. Fix `resolveHelperPath` candidates so freshly built binary path works.
- **`src/executor/pen-win.js`**: stop spawning PowerShell `Add-Type` on hot path. Make pen overlay drawing go through native helper (new lightweight op optional — if native op unavailable, skip pen overlay drawing silently and never block/fail input!). Input clicks/types must never depend on pen success.
- **`src/engine.js`, `src/state.js`, `src/screentext.js`**: fix `stateFor` catch so transient UIA failure retries once cleanly (helper lazy UIA retry) and does not poison app state; when `permission: elevated` detected attach structured `code:"ELEVATED_TARGET"` and `elevated:true` on result/error metadata for agent/HUD; ensure `open_app` treats success by actual `pid`/`window`/`running` check rather than only `x.ax` succeeding. Pass optional screenshot annotate options cleanly if `screentext` builds observe frames (coordinate with Lane 4 via defensive `opts.annotate` pass-through).

### 6.2 Lane 5 — Coordinates, cascade grounding, calibration, Responses computer client

Files exclusively owned by Lane 5:
- `src/vision/coords.js` (new — pure functions, zero imports from `agent/`):
  - `export const CONVENTIONS = Object.freeze(["pixels", "norm1000", "norm1000yx", "norm1"]);`
  - `export function normalizeConvention(c)` -> `"pixels"|"norm1000"|"norm1000yx"|"norm1"`. Maps `true` -> `"norm1000"`, `false`/null/unknown -> `"norm1000"` (callers pass explicit `"pixels"` when desired).
  - `export function modelToFrame(coords, conv, info)` where `coords` is `[a, b]` (raw model array: for `"norm1000yx"` array is `[y, x]`; for others `[x, y]`) and `info` is `{ contentWidth, contentHeight, cropOriginX = 0, cropOriginY = 0, cropWidth, cropHeight }` (`cropWidth` defaults `info.sourceWidth ?? info.contentWidth`, `cropHeight` defaults `info.sourceHeight ?? info.contentHeight`).
    - Compute normalized content fraction `(fx, fy)` in `0..1` space:
      - `"pixels"`: `fx = a / info.contentWidth`, `fy = b / info.contentHeight`
      - `"norm1000"`: `fx = a / 1000`, `fy = b / 1000`
      - `"norm1"`: `fx = a`, `fy = b`
      - `"norm1000yx"`: `fy = a / 1000`, `fx = b / 1000` (array order `[y, x]`)
    - Return `[info.cropOriginX + fx * info.cropWidth, info.cropOriginY + fy * info.cropHeight]` (rounded to 1 decimal or exact float, clamped inside `[cropOrigin, cropOrigin + cropSize]` — do not hard-clamp before computing? Clamp to `[cropOrigin, cropOrigin + cropSize - 0.5]` for safety).
  - `export function pointObjToFrame({ x, y }, conv, info)` -> named `{x, y}` always semantic horizontal `x` and vertical `y` (for `"norm1000yx"` scale `x` by `1000` and `y` by `1000` too — object fields already named x/y). Return `[ux, uy]` in uncropped source content pixels.
  - `export function frameToModel([ux, uy], conv, info)` -> inverse of `modelToFrame` returning `[a, b]` (for `"norm1000yx"` returns `[yFrac*1000, xFrac*1000]`).
  - `export function tokenInfo(token)` -> converts Lane 3 `token` (`contentWidth`, `contentHeight`, `cropOrigin`, `sourceWidth`, `sourceHeight` — note `cropWidth` in source pixels = `token.cropSourceWidth ?? token.sourceWidth`) into `info` accepted by `modelToFrame`. Put the exact `cropSourceWidth` mapping formula here (`info = tokenInfo(token)`): for a full-frame token `cropSourceWidth = sourceWidth` and `cropOrigin = [0,0]`; for a cropped token `cropSourceWidth = crop[2]` and `cropOrigin = [crop[0], crop[1]]`. Also expose `buildFrameInfo({sourceWidth, sourceHeight, contentWidth, contentHeight, cropOrigin = [0,0], cropSize})`.
- `src/vision/cascade.js` (new):
  - `export async function locateTarget(x, app, description, opts = {})` -> `{ point: [ux, uy], size: {width, height}, stage: "direct"|"cascade"|"som"|"fallback", calls, detail }` where `point` is in uncropped source content pixels and `size` is `{width: token.sourceWidth, height: token.sourceHeight}` for passing straight to `x.click(app, point, {size, token: token.id})`.
  - `opts`: `{ locate, cascade = true, annotate = true, som = true, cropSize = [360, 240], signal, maxCalls = 3 }`.
  - `opts.locate` optional async `(imageBuffer, meta) => pointResult` hook. When omitted, use `Vision` from `./index.js` (read `src/vision/index.js` and `grounding.js` to invoke existing `locate` with explicit coordinate convention — ensure `grounding.js` supports passing `convention` explicitly so `locate` prompt and parser agree!). If `pointResult` already contains a pixel point for a known image size, normalize internally; handle all `convention` values via `coords.js`.
  - Algorithm:
    1. Stage 1: call `x.observeFrame(app, { maxWidth: opts.maxWidth || 1280, annotate: opts.annotate ? { rulers: true, som: opts.som, max_marks: 80 } : undefined })` (fallback `x.frame` -> construct synthetic token `{width, height, contentWidth: width, contentHeight: height, sourceWidth: width, sourceHeight: height, cropOrigin: [0,0]}` if `observeFrame` unavailable). Call `locate`. Convert result point to uncropped source `[ux, uy]` via `coords.js` using `tokenInfo(token)`.
    2. Stage 2 (when `cascade && calls < maxCalls` and (point invalid/out of bounds, or target looks small/icon/ambiguous from `description` heuristics or `opts.forceCascade`, or `opts.alwaysCascade`)): define source crop rect centred at stage-1 point, clamped to `[0,0,sourceWidth,sourceHeight]` with size `min(cropSize, sourceSize)`; call `x.observeFrame(app, { crop, maxWidth: cropW * 2 (or 720), annotate: { rulers: true, som: false, crosshair: stage2AlreadyRan ? [ux,uy] : undefined } })`; run `locate` again on magnified crop image; convert crop point via `modelToFrame` with crop's `info` (`cropOriginX: crop[0], cropOriginY: crop[1], cropWidth: crop[2], cropHeight: crop[3]`) to uncropped source `[ux, uy]`. Draw crosshair on final verification image only if needed; return best point. Total vision calls <= `maxCalls` (hard stop).
  - Modify `src/vision/grounding.js` and `src/vision/index.js` (Lane 5 owns both, `src/vision/provider.js` protected — do not touch): allow `locate` to accept explicit `convention` override and `crosshair`/`rulers` prompt guidance ("Read x on top ruler 0–1000, y on left ruler 0–1000; rulers sit outside content margins"), and use `normalizeConvention`/`modelToFrame`/`frameToModel` instead of ad-hoc boolean checks. Keep existing exported signatures working.
- `src/vision/calibrate.js` + `src/vision/calibrate-png.js` (new, pure Node PNG writer via `zlib.deflateSync`):
  - Generates synthetic 1280×800 dark desktop-like PNG targets with known crisp button centres (8–10 targets spread across corners, edges, centre, small icons). `generateCalibrationShots()` returns `{png, points: [[ux,uy],...], width:1280, height:800}` (each shot or one multi-point sheet with per-point queries — keep `generateCalibrationCases()` array of `{png, targetPoint:[ux,uy], label}`).
  - `calibrateConvention({ locateFn, conventions = CONVENTIONS, maxCalls = 12 })` tries candidate conventions (order by prior from `provider` hint), queries `locateFn(png, expectedConv)` without touching mouse, measures mean absolute error in 0–1000 space, returns `{convention, accuracy, samples, testedAt, details}`.
  - `saveCalibration(providerKey, result)` writes `<stateDir>/grounding-calibration.json`; `loadCalibration(providerKey)` reads it (Lane 4 reads it via exported helper from `grounding.js` or `calibrate.js` for provider default convention when provider config lacks `convention`).
  - `runCalibrationCli({ providerId, model, maxCalls })` CLI entry (`node src/vision/calibrate.js --provider cs --max-calls 12`) — **only Coordinator runs it live**; subagent tests call `calibrateConvention` with fake `locateFn`.
- `src/vision/computer-use.js` (new — self-contained Responses `computer` tool loop, zero imports from protected `src/relay/*.js`):
  - `export async function probeComputerSupport({ baseUrl, apiKey, model, fetchImpl })` -> `{ supported, mode: "responses-computer"|"responses-function"|"chat-completions", toolType, detail }`. Checks `/responses` availability with minimal requests (`max_output_tokens: 16`, simple input) testing `tools: [{type:"computer"}]` and fallback `[{type:"computer_use_preview"}]` only if needed; detect explicit unsupported errors (400/404/422 mentioning tool/unsupported) vs transient network errors (don't mislabel transient timeout as unsupported). Allow injected `fetchImpl` for unit tests on port 0 (or pure fake function).
  - `export async function runComputerStep({ baseUrl, apiKey, model, inputItems, toolType = "computer", tools, fetchImpl })` -> returns `{ response, toolCalls }` normalized to our internal actions (`click(x,y,button,count)`, `type(text)`, `key(keys)`, `scroll`, `drag`, `wait`, `screenshot`) and serializes next-turn `computer_call_output` (`type: "computer_call_output"`, `call_id`, `output` with base64 image) or function outputs. Coordinate convention from `computer` native tool is **pixels of the screenshot PNG we send** — convert via `modelToFrame([x,y], "pixels", tokenInfo(token))` (subtract ruler content offset! When sending annotated image with `content_offset` outer margin to native `computer` tool, either send **unannotated** PNG for native `computer` tool so `pixels` are pure PNG pixels, or draw rulers inside margin — **rule: for native `computer` tool use mode send clean unannotated PNG (`annotate` omitted) so native pixel coordinates match PNG pixels 1:1**; pass crosshair feedback only in text next turn). Document this rule in code so Lane 4's computer-tool mode never double-offsets.
  - Adapter to `src/agent/` planner loop: export `computerToolDeclarations()` returning OpenAI Chat Completions / Responses function tool schemas for our enhanced `click` (with `mark`, `x`, `y`, `description`), `type`, `key`, `scroll`, `open_app`, `wait` for unified routing when native computer tool isn't supported. Do not edit protected `src/agent/chat.js` or `src/config.js`.


> Contract index: Lane 4 & Lane 6 contracts live in `docs/windows-overhaul-plan-lanes-4-6.md`; Lane 7-10 contracts and integration gates live in `docs/windows-overhaul-plan-lanes-7-10.md`; lab-backed SOTA upgrades live in `docs/windows-overhaul-sota.md`.
