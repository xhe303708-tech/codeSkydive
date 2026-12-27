<p align="center"><img src="app-win/src/codeSkydive.Win/Assets/codeSkydive.png" width="128" height="128" alt="codeSkydive"></p>

<p align="center"><b>English</b> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.zh-TW.md">繁體中文</a></p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT"></a>
  <img src="https://img.shields.io/badge/Node.js-20%2B-339933" alt="Node.js 20+">
  <img src="https://img.shields.io/badge/MCP-HTTP%20%26%20stdio-111827" alt="MCP: HTTP and stdio">
  <img src="https://img.shields.io/badge/Windows-11-0078D6" alt="Windows 11">
  <img src="https://img.shields.io/badge/macOS-14%2B-000000" alt="macOS 14+">
</p>

# codeSkydive

**Give any AI agent hands on your computer — with local execution and proof it worked.**

codeSkydive is a computer-use execution layer for AI agents. A user tells an agent what they want in plain language; the agent sends one intent to codeSkydive; codeSkydive operates the real desktop, application or taskbar, then verifies what happened and reports the result.

It is not another chat app and not a model. It is the layer that makes an AI model useful on a real computer: it knows where to click, how to type, when to wait, how to recover, and how to prove that the job is done.

<p align="center"><img src="submission/assets/architecture.png" width="820" alt="codeSkydive architecture: agents connect through MCP to the Node.js service; the service drives the platform helper, the WinUI feedback layer and the target desktop, application or taskbar"></p>

## See it work

These are fresh recordings from the current Windows build, made for this repository.

<p align="center"><img src="docs/images/codeskydive-calculator.gif" width="340" alt="codeSkydive drives Windows Calculator: Escape, then 12+30=, and the display reads 42"><br><sub><b>Calculator · native Windows helper.</b> codeSkydive clears the display and types <code>12+30=</code>; the current build reads <code>42</code>. Real screen capture.</sub></p>

<p align="center"><img src="docs/images/codeskydive-2048.gif" width="440" alt="codeSkydive plays 2048 in Microsoft Edge through its browser CDP bridge; 12 arrow moves raise the score from 20 to 80 and create a 16 tile"><br><sub><b>2048 · browser CDP route.</b> 12 arrow-key moves through codeSkydive's browser CDP bridge: score 20 → 80 and a 16 tile is built. Real browser capture.</sub></p>

## What you can do with it

- **Drive any app through an MCP agent.** Connect Claude Code, OpenCode, DeepSeek Harness or any MCP client and say what you want done. The agent does not need a new tool for every button.
- **Turn one sentence into a whole plan.** Open an app, click an element, type text, press keys, scroll, drag, locate a target visually, wait for a condition and verify the result — all in one `act` call.
- **Work across the real desktop.** Desktop icons, application windows and the Windows taskbar are first-class targets. The native helper uses UIA, MSAA and Win32 and returns a picture of what changed.
- **Automate browsers too.** Chromium pages can use the fast CDP route; anything unsupported falls back to real keyboard and mouse input. The 2048 recording above is this route in action.
- **Use it for everyday work.** Calculator and Notepad, forms and settings windows, batch clicks, spreadsheet cells, file dialogs, browser games like 2048, and repeatable desktop chores.
- **Let the model stay yours.** You choose a local model, an OpenAI-compatible endpoint or a hosted relay. API keys stay in your local configuration.
- **Stay in control.** Background input is the default; foreground input needs a reason. Password fields and credential surfaces fail closed before any cloud request. High-risk apps, elevated windows and an active user produce explicit refusals or deferrals.
- **See the agent work.** The built-in text/voice bar, result card and CUA cursor overlay show the target, the action and the outcome. Visual feedback never blocks the real input.

## How it compares

| | **codeSkydive** | ChatGPT / Operator-style computer use | Single-step MCP computer-use wrappers |
|---|---|---|---|
| What it is | A local execution layer any MCP agent can call | A model-driven agent experience | MCP tools that expose one action at a time |
| Task unit | One `act` plan with many steps | Model loop: screenshot → think → act, one action per turn | One tool call per action |
| Waiting | Local conditions and deadlines | Model decides the next turn | Usually decided by the caller or model |
| Result | Five states with per-step evidence and a hint | Model interprets a screenshot | Usually a simple success/error response |
| Local verification | Readback, snapshots, conditions and timing | Mostly model self-description | Usually left to the caller |
| Windows execution | Rust helper using UIA, MSAA and Win32 | Provider-specific implementation | Depends on the wrapper |
| Models | Local, OpenAI-compatible or hosted relay | Tied to the provider | Depends on the wrapper |
| Clients | Any MCP client | Tied to the provider's app/API | Any MCP client |

The comparison is architectural, not a controlled timing or cost benchmark. codeSkydive does not claim to replace your model; it gives your model a safer, verifiable way to use a computer. Only the codeSkydive figures in the next section were measured in this repository.

## Current Windows build

The Windows product is a WinUI 3 shell around the shared Node.js service: launch surface, command bar, result card, settings, tray, voice input and the CUA overlay.

<p align="center"><img src="submission/assets/launch-current.png" width="360" alt="codeSkydive Windows launch surface"><br><sub>The current Windows launch surface.</sub></p>

<p align="center"><img src="submission/assets/settings-model-current.png" width="620" alt="codeSkydive Windows model settings"><br><sub>Model configuration in the current Windows app.</sub></p>

The helper is built for real desktops: health checks are answered directly on the pipe reader, UIA and control work use separate worker pools, and a watchdog restarts the helper when a foreground input call or request stops making progress. A hung target cannot keep voice preflight and later input queued indefinitely.

## CUA and real-machine tests

| Check / demo | What it proves | Result |
|---|---|---|
| Calculator, native helper | Click/keystroke delivery and readback on a real Windows app | `12+30=` → **42**; GIF recorded above |
| 2048 in Edge, browser CDP route | Browser keyboard input through codeSkydive's CDP bridge | 12 moves; score **20 → 80**; **16 tile** built; GIF recorded above |
| CUA feedback suite | Target binding, cursor overlay and taskbar targets | `test/cua-animator-ui.test.js`, `test/cua-objects*.test.js`, `test/win-taskbar.test.js` pass in the full suite |
| Frozen-window watchdog | A stuck foreground input call cannot wedge the helper | synthetic test: helper restarted after a **10 s** stalled lock |
| Node.js suite | Service, agent, executors, voice, platforms and regressions | **1343 tests — 1336 passed, 7 skipped, 0 failed** |
| TypeScript | Service types | **passed** |
| Rust helper | Native Windows execution | **105 passed, 0 failed** |
| WinUI Release | Windows product build | **0 errors, 42 analyzer warnings** |
| Helper doctor | Desktop session, UI Automation and window capture | helper, interactive session, UIA and capture probes passed |

The direct helper health RPC answers in **0.2–0.4 ms** once the pipe is open. Windows long-task benchmarks are not available yet, so no Windows task-success rate is reported. Full machine-readable and document evidence lives in `submission/` and `test/`.

## Quick start

Requirements: Node.js 20 or newer, the Rust stable MSVC toolchain, .NET SDK 10 and the Windows SDK. The macOS app is under `app/` and builds with Xcode on macOS.

```powershell
git clone https://github.com/xhe303708-tech/codeSkydive.git
cd codeSkydive
npm ci
cargo build --release --manifest-path native-win/Cargo.toml
.\app-win\build.ps1
.\app-win\build\codeSkydive.exe
```

The service exposes MCP over Streamable HTTP at `http://127.0.0.1:18790/mcp` and over stdio with `node bin/codeskydive.js mcp`. Check a running installation with:

```powershell
Invoke-RestMethod http://127.0.0.1:18790/health
node bin/codeskydive.js doctor
```

## Repository layout

| Path | Contents |
|---|---|
| `src/` | Shared Node.js service: MCP contract, planning, scheduling, waits, verification, voice, providers and local grounding |
| `native-win/` | Rust helper for Windows: UIA/MSAA/Win32 execution, capture, input safety and worker pools |
| `app-win/` | WinUI 3 Windows application and installer scripts |
| `native/`, `app/` | macOS helper and application |
| `test/` | Unit, integration and Windows desktop test suites |
| `docs/` | Executor contracts, platform notes and research |
| `submission/` | Technical document, reproduction guide, AI collaboration report and prompt evidence |

## Documentation

- [Technical document](submission/02-technical-document.md)
- [10-minute reproduction guide](submission/04-10-minute-reproduction.md)
- [Windows executor contract](docs/windows-executor.md)
- [Native executor contract](docs/native-executor.md)
- [AI collaboration and prompt evidence](submission/03-ai-collaboration-report.md)

## License

MIT. Third-party components and attribution are listed in [NOTICE.md](NOTICE.md).
