<p align="center"><img src="../design/icon/codeSkydive-1024.png" width="128" height="128" alt="codeSkydive icon"></p>

# codeSkydive for macOS

codeSkydive for macOS is the native desktop host for the shared codeSkydive service. It owns the macOS permissions the service needs, starts and supervises the local service, and provides a menu-bar item and command bar for interacting with any connected MCP agent or the built-in agent.

## What is in the app

- **Service host.** The app probes the local codeSkydive health endpoint and either uses an already running service or starts the bundled service and supervises it. The service is the same cross-platform Node.js service used on Windows.
- **Permissions.** Guided onboarding for Screen Recording, Accessibility and Microphone access, with a drag target for the relevant System Settings list.
- **Command bar.** Text and voice input, a listening state, steering for a running task, cancellation and a result card that keeps the original request and the structured outcome.
- **Cursor feedback.** The command bar, cursor companion, application window targets and taskbar targets share the codeSkydive visual feedback protocol with the Windows application.
- **Settings and tray.** Model provider, voice, shortcuts, connected clients, service state and permissions, available in English, Simplified Chinese and Traditional Chinese.
- **Protocol parity.** The macOS app and the Windows app use the same `observe` / `act` MCP contract and five-state action results.

## Build

Requirements: macOS 14 or later, Xcode command-line tools, and Node.js 20 or later for the build.

```sh
app/build.sh                  # compile, bundle and sign
app/build.sh --notarize       # also notarize, staple and create the distribution zip
app/build.sh --install --open # install into /Applications and launch
open -g app/build/codeSkydive.app
```

`build.sh` uses the first Developer ID Application identity in the keychain when one is available, otherwise an ad-hoc signature. Notarization uses `NOTARY_PROFILE` or `NOTARY_KEY_PATH`, `NOTARY_KEY_ID` and `NOTARY_ISSUER_ID`. The bundled service comes from the committed service tree; `--worktree-service` uses the working tree instead.

## Shared components

The application lives in `app/`. The macOS helper is in `native/`, the shared Node.js service is in `src/`, and the public integration contract is described in `docs/native-executor.md`. Windows build and verification instructions are in the repository root README and `submission/04-10-minute-reproduction.md`.

## License

MIT. Third-party components and attribution are listed in [NOTICE.md](../NOTICE.md).
