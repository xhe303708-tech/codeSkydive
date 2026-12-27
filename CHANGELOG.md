# Changelog

## 0.0.1 - 2026-12-27

### Added

- Intent-level MCP tools `observe` and `act`; one `act` call carries a complete UI plan with steps, conditions and a five-state result.
- Shared Node.js service for macOS and Windows: planning, scheduling, waits, verification, local-first grounding, voice and provider configuration.
- Windows Rust helper for UIA, MSAA, Win32, screenshots, target resolution and input routing.
- WinUI 3 Windows application with launch surface, command bar, result card, settings, tray, voice input and the unified CUA overlay.
- macOS application and helper in the shared repository.

### Reliability

- Health and ping requests are answered directly on the helper pipe reader instead of waiting for a worker thread.
- UIA reads and control operations use separate worker pools, so a slow accessibility provider cannot drain input capacity.
- A watchdog restarts the helper when a foreground input call or a request stops making progress; a hung target window fails fast instead of blocking later input.
- The helper watchdog and worker-pool behavior covered by Rust unit tests and a synthetic frozen-window verification.

### Verification

- Node.js: 1343 tests, 1336 passed, 7 skipped, 0 failed.
- TypeScript: typecheck passed.
- Rust helper: 105 tests passed, 0 failed.
- WinUI Release: 0 errors, 42 analyzer warnings.
- Windows helper doctor: helper, interactive session, UIA and capture probes passed.
