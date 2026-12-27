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

**A local computer-use execution layer for any MCP agent.**

codeSkydive accepts an intent, executes the UI plan on the local machine, and returns verifiable results. The agent submits a whole plan in one MCP call instead of paying a model round trip for every click.

<p align="center"><img src="submission/assets/architecture.png" width="820" alt="codeSkydive architecture: agents connect through MCP to the Node.js service; the service drives the platform helper, the WinUI feedback layer and the target desktop, application or taskbar"></p>

## What it does

- **Intent-level MCP.** The core protocol has two tools: `observe` and `act`. One `act` call can contain clicks, typing, keys, scrolling, dragging and conditional waits.
- **Verifiable execution.** Every step returns an effect, not only an `ok` flag: `confirmed`, `partial`, `unverifiable`, `suspected_noop` or `refused`.
- **Background first.** Input prefers the background path and asks for foreground input only when the target requires it. High-risk targets, elevated windows and an actively used desktop produce explicit refusals or deferrals.
- **Native Windows execution.** A Rust helper speaks the codeSkydive protocol over a named pipe and covers UIA, MSAA, Win32 messages, screenshots, target resolution and input routing.
- **Unified visual feedback.** Desktop, application and taskbar targets share one CUA overlay for the pointer, press feedback, target bounds and status hints. Feedback is not a precondition for the action.
- **Local-first grounding.** Element, text and local-vision routes come before a remote model; password fields and credential surfaces fail closed before cloud requests.

## Current Windows build

The Windows product is a WinUI 3 shell around the shared service: launch surface, command bar, result card, settings, tray, voice capture and the CUA overlay.

<p align="center"><img src="submission/assets/launch-current.png" width="360" alt="codeSkydive Windows launch surface"><br><sub>The current Windows launch surface.</sub></p>

<p align="center"><img src="submission/assets/settings-model-current.png" width="620" alt="codeSkydive Windows model settings"><br><sub>Model configuration in the current Windows app.</sub></p>

The current build includes a reliability path for real desktops: health checks are answered directly by the helper pipe reader, UIA and control work use separate worker pools, and a watchdog restarts the helper when a foreground input call or a request stops making progress. A hung target therefore cannot keep the voice preflight and later input queued indefinitely.

## Verification

| Check | Command | Current result |
|---|---|---|
| Node.js suite | `npm test` | 1343 tests: 1336 passed, 7 skipped, 0 failed |
| TypeScript | `npm run typecheck` | passed |
| Rust helper | `cargo test --manifest-path native-win/Cargo.toml` | 105 passed, 0 failed |
| WinUI Release | `.\app-win\build.ps1` | 0 errors, 42 analyzer warnings |
| Helper doctor | `node bin/codeskydive.js doctor` | helper, interactive session, UIA and capture probes passed |

The direct helper health RPC answers in 0.2–0.4 ms once the pipe is open. A synthetic frozen-window test held a foreground input call until the watchdog restarted the helper after 10 seconds. Windows long-task benchmarks are not available yet, so no Windows task-success rate is reported.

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
