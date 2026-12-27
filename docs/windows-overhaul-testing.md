# Windows Overhaul — High-Intensity Acceptance Benchmarks & Anti-Cheat Rules

Date: 2026-12-25. Companion addendum to `docs/windows-overhaul-plan.md` (Section 8 integration gates are extended by this file).
All rules in the main plan still apply: never touch the 32 protected files (audit findings on protected files go into a written list, never edit them), never git commit, <= 300 lines/file, no real API calls by subagents, only Coordinator runs live tests within <= 30 total external inference/TTS API calls (the local app-monitoring arithmetic, 2048 and video verification steps below use OCR/UIA/pixel verification that cost **zero LLM API calls** — model calls only happen when testing model-grounded perception, and must be budgeted inside the 30-call cap by using multi-action batches / local UIA-aided perception where appropriate, or clearly report if additional budget is requested before exceeding 30).

## 0. Anti-cheat instrumentation (prove mouse-driven operation, not commands)

1. Run traces record every tool call (`open_app`, `click` via/route, `type`, `key`, `element` etc.). For GUI-only tests, Coordinator asserts on the recorded trace:
   - Zero `open_app` / `open` calls with URLs or file paths.
   - Zero shell / terminal / `powershell` / `Start-Process` / `cmd /c start` invocations.
   - Zero direct navigation commands (no CDP `Page.navigate`, no `web-route` URL injection, no `open_app("browser", url)`).
   - Mouse clicks report `via: "send-input"` (physical input) — not `uia:Invoke`, not `msaa` default actions, not `post-msg`, not DOM `.click()` — for the target "physical mouse" test suites (CDP `Input.dispatchMouseEvent` counts as physical mouse event input only in a separate explicitly-labelled CDP mode).
2. Process parent verification: when testing "open via mouse click on desktop icon", verify the launched browser's `ParentProcessId` is `explorer.exe` (desktop shell launched it after real mouse double-click on the icon), NOT `node.exe` or `powershell.exe` or `codeSkydive.exe`. Use `(Get-CimInstance Win32_Process -Filter "ProcessId=<pid>").ParentProcessId` in PowerShell or Win32 in Node.
3. Save an **audit evidence pack** per benchmark under `<stateDir>/overhaul-bench/<runTimestamp>/`:
   - Timeline of atomic actions (timestamp, action, screen point clicked, via, effect, changed_ratio).
   - Before/after screenshot of key milestones + annotated screenshot with crosshair of every mis-hit or failed step.
   - Summary `report.json` with exact denominators (e.g. `clickedButtonsCorrect: 487/500`), accuracy %, mean/p95 step latency, retries, aborts and reasons.
   - Never fabricate numbers; report real measured values.

## 1. High-intensity test A — Calculator arithmetic by PHYSICAL MOUSE ONLY

Goal: prove coordinate precision, window-move tracking, scaling independence and non-blind verification on Windows.

Target app: Windows Calculator (`计算器`), started as a **dedicated test instance** owned by the test (if Calculator is single-instance/UWP and already open, first check if it belongs to user session — only use it after explicitly noting or prefer Windows Calculator in its own session; close only the window/instance the test opened at cleanup via mouse `Alt+F4` or close button click).

Strict input rules:
- Operate Calculator buttons **exclusively via physical mouse clicks (`via:"send-input"`)** derived from **screenshot grounding** (`mark` from SoM annotated frame or `locateTarget` cascade or normalized `x,y` -> `toFrame` click with token binding). Do NOT use `element`/UIA `Invoke` to press calculator buttons in this benchmark (UIA may only be used **read-only after each problem** to read the Calculator display result text, or OCR read of the display area — UIA read-only display read avoids LLM API spend per problem so 100+ problems run free!).
- Ground-truth reference: compute expected value in Node (`BigInt` for large integers where appropriate, decimal rounding tolerance `1e-6` relative for divisions/square roots). Note Windows Calculator's percent/operator semantics — design expressions to be unambiguous sequential calculator key sequences (`C`, `1` `2` `+` `5` `×` `3` `=` etc. matching Calculator's immediate-execution behavior, or standard arithmetic expressions evaluated sequentially). Pre-verify ground truth by running reference cases once and cross-checking with Python/Node math.
- Problem mix (run **>= 100 problems**, >= 1,500 physical button clicks total):
  - 30 integer `+` `-` `×` `÷` expressions (clean divisibility).
  - 20 decimal arithmetic (e.g. `12.5 + 7.25`, `3.6 × 1.25`, non-terminating division checked within tolerance).
  - 15 multi-operator sequential chains of 6–12 button presses (mixed digits, operators, decimal points).
  - 10 `%`, `√` square root, `1/x` reciprocal, `x²`, `±` sign flip.
  - 10 backspace (`⌫`) + `CE` / `C` error-correction sequences (deliberately type wrong digit, press backspace/CE, retype correct digit, finish).
  - 10 `MC` / `MR` / `M+` / `M-` memory sequences (if UIA says memory buttons enabled).
  - 5 large-number chains (7–10 digits operands) + clear before each.
- **Stress perturbations injected between problems** (critical regression tests for our bugs):
  - Every ~10 problems: **physically drag Calculator's title bar with the mouse** to a new screen position (e.g. move by +260, +140 px, then near a screen edge, testing multi-monitor/negative coords only if safe second monitor exists — do not push window off visible screen!) then immediately compute next problem **without manually resetting coordinates** — executor must re-read live window rect (`DwmGetWindowAttribute`) and click the right buttons.
  - Every ~15 problems: resize Calculator window (drag corner or `Win+Up`? Use physical mouse drag on bottom-right corner grip or resize via window API with accompanying screenshot capture — to test coordinate mapping fairly, resize via `SetWindowPos` or drag, then recapture annotated frame and compute next problem via mouse clicks).
  - Vary observation `maxWidth` across problems (e.g. 960, 1280, 1600, full window width) to prove `captureId` + `size` token binding eliminates wrong-scale clicks (previously `lastSize` mismatch would hit wrong buttons here).
  - Inject a **deliberately shifted target** once every 20 problems in a controlled test page or verify circuit breaker separately with synthetic loop test (do not cause real Calculator harm — Calculator harmless; test that futility breaker stops runaway loops on a non-functional sequence like clicking an already-pressed memory-disabled button with zero screen change).
- Metrics & iterative tuning ("多强度测试 训练 调整"):
  - **First-try click point accuracy**: fraction of clicks whose physical point landed inside the intended button's bounding rect (verified via UIA hit-test / button flash / display result + local effect).
  - **Zero-retry problem pass rate** (all button presses correct on first attempt -> exact expected display value).
  - **Final verified problem pass rate** (allowing agent's observation + self-correction review loop after `unchanged`/wrong result to press `CE` and re-enter).
  - **Runaway click count max** must never exceed 5 ineffective clicks (circuit breaker proof).
  - Target thresholds: first-try click point accuracy **>= 98%**, zero-retry problem pass rate **>= 95%**, final verified pass rate **>= 99%**, runaway max <= 5.
  - Loop protocol: if below target, run failure triage on saved screenshots/crosshair logs -> fix root cause in code (grounding prompt, SoM centers, `toFrame` rounding, live window rect, focus session, model convention from calibration) -> **re-run full suite** (max 3 tuning iterations so API budget stays within limit; free UIA-SoM-mark physical clicks can be measured at scale without spending model calls on every press). Also log every miss point vs true box center into `<stateDir>/overhaul-bench/.../misses.jsonl` and append to grounding training SFT export samples for Lane 9's dataset.

## 2. High-intensity test B — Play 2048 via GUI (mouse-opened, mouse + keyboard controlled)

Goal: sustained accuracy on a fast grid game, menu/restart clicks, keyboard key reliability, and visual state tracking.

Target:
- Prefer a **deterministic seeded local 2048 HTML5 game** served from `http://127.0.0.1:<port>/` in a **dedicated isolated Edge window** (`--user-data-dir=<tempdir> --no-first-run --new-window` — never touch user's default browser profile/tabs). Provide a clean, self-written original HTML/JS 2048 implementation in `scripts/win-overhaul/2048-harness.html` (owned by Lane 10 or Coordinator — single HTML file with standard 4×4 2048 rules: arrow keys merge tiles once per move, spawn 2 (90%) or 4 (10%) or seeded deterministic sequence via `?seed=1234` for exact reproducibility, expose read-only board state in visible on-screen text `Board:` + tile grid so verification can read state via screenshot/OCR/DOM observation, and clickable **New Game**, **Undo/Keep playing** UI buttons).
- Browser must be opened via GUI (see Test C's desktop shortcut method — double-click desktop `.lnk` with physical mouse, verify parent process `explorer.exe`, then click address bar and type URL with keyboard + Enter — not `open_app(url)`).

Phases (play **>= 3 full games** on fixed seeds + random seeds, >= 300 game moves total, >= 1 hour-equivalent equivalent action count or until >= 2000-tile / game-over condition — bounded to a practical time budget such as 15–20 minutes total using fast local non-LLM greedy/heuristic policy for bulk moves and LLM vision for periodic strategic decisions within API cap):
1. **Input fidelity benchmark (deterministic seeds)**:
   - With `?seed=...` fixed, for 100 precomputed random arrow directions (`Up/Down/Left/Right`), send arrow keys through physical `SendInput` key events after clicking the game board once with physical mouse, then assert expected board state (computed by reference 2048 JS engine in test runner) matches actual on-screen board state **>= 98% of moves** (zero dropped keys, zero stuck modifier keys, zero focus loss!). Any mismatch triggers immediate diagnosis (focus stolen? IME intercepting keys? key repeat rate?) and re-test.
2. **Mouse UI control accuracy**:
   - Click `New Game` / `Try again` button via physical mouse grounding >= 15 times across different window positions/sizes (move browser window 5 times via mouse title-bar drag) — target **100% hit rate**, no clicking wrong tile/UI element.
   - Click `2048` score/restart controls and test `Esc` does not break state.
3. **Strategic play test**:
   - Use a simple greedy monotonic/corner heuristic reading visible board state via UIA/OCR (free) to play full games to game-over, **while physical key presses go through our `Native` input executor** (proves high-frequency key delivery). Verify final score/tile count matches game engine state, and report average max tile reached (e.g. 1024/2048), survival moves count, and illegal-move rate.
   - Also run a smaller LLM-planner strategy test (within remaining API budget, e.g. 2 games capped at 30 turns each) to evaluate multimodal understanding of 2048 board from annotated screenshots — report real score/turn efficiency.

## 3. High-intensity test C — Open video and watch it BY MOUSE ONLY (Skydive-style GUI flow)

User's explicit rule: "打开视频 观看 并且不是命令打开而是鼠标调用，和 GPT 的 Skydive 一样".

Strict flow (every step GUI-driven via mouse, typing only after mouse-clicking an input box):

1. Prepare a **desktop shortcut `.lnk`** on a **safe visible location**: instead of writing to the user's real desktop permanently, create a temporary folder or place a shortcut on the desktop named clearly (e.g. `codeSkydive-VideoTest-Edge.lnk` pointing to `msedge.exe` with `--user-data-dir=<tempProfileDir> --no-first-run --start-maximized`) and **remove it in cleanup**. Position it where it is visible and not occluded.
   - Why a shortcut: clicking it genuinely launches an isolated test browser via Explorer shell so we never touch the user's personal browser session/history/cookies, while still proving pure GUI mouse launching (`ParentProcessId == explorer.exe`).
2. Step 1 — **Mouse double-click the desktop icon** using screenshot grounding (`mark` or coordinates from annotated screenshot of desktop): locate shortcut icon label/icon on desktop, physical double-click (`count: 2`, `via:"send-input"`). Assert a new browser window opens and its process parent is `explorer.exe`.
3. Step 2 — **Mouse click on address bar / browser content**: move physical mouse into browser window, click inside page/body first or click address bar region via visual coordinates (`click` `via:"send-input"`), then type URL/search using keyboard (`type`) and press Enter (`key`). Never call `open_app(url)`.
4. Test target portal (do BOTH):
   - **Portal A — Real local mock video site** (`scripts/win-overhaul/video-portal/` served on `127.0.0.1:<port>`):
     - Built with original HTML/CSS/JS looking like a real video site (header search input + search button, category tabs, 6–9 clickable video cards with thumbnails, title text, duration badges, hover effects, a simulated modal banner/popup overlay on entry with a close `×` button to test popup handling!).
     - Host **3+ real playable video files** (`.mp4` or `.webm` with actual moving animation and audio track — generate locally without network: check if `ffmpeg` exists via `Get-Command ffmpeg`; if yes render 10s test patterns with moving shapes/text and sine audio; if no ffmpeg, generate video in an isolated headless/offscreen browser canvas via `MediaRecorder` to a real `.webm` Blob saved to disk and verified non-empty & playable — record file size and duration in report).
     - Videos must render real moving visuals over time so pixel-change checks on the `<video>` region are non-trivial (verify moving content region changes between t=1s and t=3s while static background UI region outside player does not — smart test to prove agent is watching the actual video, not just scrolling page!).
   - **Portal B — Real public video website** (choose stable reachable site in China: `https://www.bilibili.com` recommended given user location, fallback `https://www.youtube.com` if reachable; test site connectivity from shell first with plain HTTP GET, do not spend LLM budget on connectivity checks):
     - In the mouse-launched isolated browser: click address bar with mouse -> type `bilibili.com` -> Enter.
     - Dismiss cookie/login popup via **mouse click** on its close button (grounded visually).
     - Click search input box via **mouse**, type a benign keyword like `自然纪录片 4K` or `猫咪` via keyboard `type`, click the search button (`搜索`) via **mouse click** (or press Enter after clicking input — prefer clicking search button to test mouse invocation).
     - Click the first suitable video thumbnail card via **mouse click** (verify URL changed by screenshot/DOM read-only, and player page loaded).
5. Watch & interact phase (Skydive-like understanding):
   - Verify video actually starts playing: check play button state via visual observation + **pixel diff inside video viewport** over >= 3 seconds (video frame region changes while player chrome static; also read progress time text via UIA/OCR if available). If autoplay is blocked or paused (common on Bilibili), agent must **click the video center / play button with physical mouse** to start playback and re-verify `effect:"changed"` / moving pixels!
   - "Watch" for **15–30 seconds**: take 3–4 observations spaced ~5 s apart; verify playback progress advances and scene frames change. Produce a factual summary of what is happening in the video (visual content description, progress bar position, playing/paused status, video title).
   - Mouse UI controls on the video player (all via physical mouse click):
     - Click player pause button / center -> verify frame pixels **stop changing** over 2 s and pause icon appears -> click play again -> verify pixels resume changing.
     - Click fullscreen button (or player fullscreen icon) via mouse -> verify video area fills window/monitor (`window` bounds match fullscreen rect) -> press `Esc` via keyboard -> verify exits fullscreen back to normal window.
     - Adjust volume or seek by clicking progress bar at ~30% via mouse (optional — click progress bar at 30% x position and verify current time jumped forward significantly via OCR/UIA/pixel).
   - Also test popup/ad interruption handling: if an overlay/modal/ad appears over video during watching, agent notices zero video pixel change or covered region, closes it by mouse click, and resumes watching.

Metrics for Test C:
- GUI-only compliance: **100%** — zero `open_app(url)`, zero shell launch, zero `Page.navigate`; browser process parent is `explorer.exe`; navigation/search/button interactions executed by `via:"send-input"` clicks and keyboard `type`/`key`.
- Completion milestones (10 binary checkpoints): (1) desktop icon found & double-clicked, (2) browser launched via Explorer, (3) URL typed after mouse-clicking address bar, (4) portal loaded, (5) entry popup closed via mouse (or absent), (6) search/card clicked via mouse to reach video, (7) video verified playing by pixels, (8) pause via mouse verified frozen frames, (9) resume via mouse verified playing, (10) fullscreen via mouse + Esc exit verified. Target **10/10** on local portal and **>= 9/10** on real public site (document external site/network blockers honestly if e.g. login wall blocks specific card).
- Watch summary accuracy: video title & state correctly described, time-progressed confirmed.

## 4. Overall project "unreasonable parts" audit and fix

User asked: "并且对整体项目 不合理的地方进行更新更改".

Scope: Windows experience, agent loop, executor bridge, voice/TTS/ASR separation, HUD settings/onboarding, logging/retention, resource hygiene — deliver both **code fixes (tested)** and a written audit report `docs/windows-parity/audit-2026-12-25.md` (English doc per repo rule; include Chinese summary in final chat).

Audit & fix candidates (Coordinator assigns each item to the existing lane owner of that file — message the already-running subagents or handle in integration serially; **never spawn extra parallel agents that edit already-claimed files**, never touch the 32 protected files — record items requiring protected files in a "Deferred to protected-tab owner" table):

1. **Misleading permission/integrity UX**:
   - `RequirementsChecker.cs` / `Resources` strings (`Req_IntegrityOk`/`Req_IntegrityWarn` are in protected `.resw` — cannot edit them directly; override presentation in `SystemPanes.cs`/onboarding UI via `OverhaulStrings` where we render our own labels, and note `.resw` key changes needed in audit table).
   - Onboarding / permission cards that tell high-integrity users to "run normally / unelevated" — replace displayed logic in non-protected `.cs` files so Medium and High are explained truthfully and offer the Admin control toggle when target apps are High.
2. **PowerShell & process-spawn anti-patterns on hot paths**:
   - Audit all remaining `powershell.exe` / `Add-Type` spawns in `src/executor/`, `src/platform/win32*.js` (grep `powershell`, `Add-Type`, `Start-Process`). Move routine `open`/`raise`/`focus`/`click`/`type` to native pipe; where PowerShell remains necessary (rare shell ops only), add `-NoProfile -NonInteractive -ExecutionPolicy Bypass` and set `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8` or decode stdout using OEM/GBK codepage (`GetEncoding(936)` fallback on win32 when UTF-8 decode yields U+FFFD) so Chinese output never becomes mojibake. Cache any compiled C# type once per process, never compile per call.
3. **Silent `catch {}` swallowing & unhelpful error returns**:
   - Audit `src/agent/`, `src/executor/`, `src/platform/win32.js` for bare `catch {}` on critical paths (window lookup, open verification, UIA state read, input verification) that convert real failures into silent no-ops or misleading `"ok"`. Convert to structured results with `code`, `retryable` boolean, and actionable `note`, while keeping non-critical best-effort cleanups explicitly commented as intentional.
4. **COM / memory / file leaks**:
   - Native helper: check UIA element map growth and cached frame buffers (`shared.rs`) — bound per-window frame/mark caches (e.g. last 2 frames & last 200 marks per hwnd), prune entries for closed HWNDs (`IsWindow` check on access + periodic sweep), ensure UIA `IUIAutomationElement` pointers are dropped (not stored forever across windows). Ensure temporary PNG / PCM files from TTS worker or calibration are deleted on success AND error paths (`finally` / Drop guard).
   - Node service traces & logs (`stateDir()/traces/*.jsonl`): check total size on disk; if logs grow unbounded, add or document safe size-based retention (rotate/delete trace files older than N days or total dir cap e.g. 500 MB — do not delete current active run trace; make cap configurable in state file, never delete other-tab test outputs).
5. **Model & tool prompt inconsistency on Windows**:
   - Remove leftover macOS-only terminology ("Accessibility permission", `open -a`, AppleScript, `Cmd` shortcuts when on Windows — use `Ctrl` on Windows, `Cmd` only on macOS) in Windows-active tool descriptions and prompts (check `src/agent/tools.js`, `shots.js`, `preflight.js`, `playbooks.js`, `product-docs.js` — only edit non-protected files in your ownership and verify platform guards).
   - Check `alt`/`meta` modifier mapping in `keyname.rs` and `src/agent` so model `"meta"`/`"cmd"` on Windows maps sensibly (or explicitly documented `win` key for Start menu — test Win key opens/closes Start via mouse dismiss on isolated test to be safe; do not disrupt user's open windows).
   - Tool schema duplication/confusion: ensure `element` (legacy UIA index) and `mark` (SoM `#ID` on current screenshot) descriptions clearly tell model to prefer `mark` and never mix stale IDs across screenshots (add `captureId` staleness warning if model passes old mark id after window changed).
6. **HUD settings & onboarding usability**:
   - `HudScale: 0.9` leftover setting handled (clamped >= 1.0); add "恢复默认 HUD 样式与位置" button in Settings HUD section (calls `ResetPlacement` + `ApplyHudMaterial("acrylic")` + `ApplyHudTheme("dark")`).
   - Settings close/reopen persistence: verify `execution-permission.json`, `tts-settings.json`, `hud-appearance.json`, `admin-control.json` and `hud-placement.json` all survive app restart and Node service restart independently (test each by restarting test service instance on port 0 or reloading settings module, not killing user's main service unnecessarily).
   - Ensure hotkeys on Windows don't conflict with permission three-tier switching and Esc always stops run immediately (`loop.js` abort signal propagation test).
7. **Parity documentation (`docs/windows-parity/gaps.md`)**:
   - AGENTS.md requires platform parity gaps named with evidence: read `docs/windows-parity/gaps.md` (if exists; create new section in a NEW dated doc if file protected/untracked or just update cleanly after checking git status — `docs/windows-parity/gaps.md` was not in protected list, still only Coordinator edits it during integration). Document what Windows gained (TTS tri-engine, 3-tier permission menu, admin control helper, SoM/crosshair/cascade, physical focus sessions, circuit breaker, native HUD Acrylic/Mica, drag persistence) and what gaps remain (e.g. UIAccess unsigned dev builds limitation, macOS liquid glass vs Windows Acrylic defaults, UAC secure desktop human-only rule).
8. **macOS (`src/` cross-platform) safety**:
   - Shared `src/` changes must remain cross-platform safe: gate Windows-specific foreground/physical defaults with `platform.os === "win32"` (or `process.platform === "win32"`) so macOS default background behavior and existing tests on macOS fakes are not broken. Run full `npm test` to verify.

## 5. Final deliverables expected from the overhaul

1. All code integrated and compiling (native helper release binary built & verified, WinUI app release build verified; safe deployment of new binaries + clean restart steps performed or clear user click path — note restarting `codeSkydive.exe` to load new HUD will briefly restart the command bar, coordinate cleanly and tell user).
2. Audit document `docs/windows-parity/audit-2026-12-25.md` + research report `docs/research/windows-grounding-and-skydive.md`.
3. Benchmark evidence pack in `%LOCALAPPDATA%\codeSkydive\overhaul-bench\<timestamp>\` containing Calculator, 2048, Video GUI-only, UIA stress and circuit-breaker reports (`report.json` + key screenshots with crosshairs for misses), plus screenshots of new HUD (default acrylic skin with zero jaggies, three-tier permission menu matching user reference layout, TTS separated from ASR in Settings).
4. Chinese final summary to user with real measured numbers (never rounded up or invented), exact API request count consumed out of 30, comparison of `gpt-6.3-astra` vs `gpt-6.2-sol` and `computer` tool / `/audio/speech` support results, unresolved items and exact how-to-use guide for the new controls.
