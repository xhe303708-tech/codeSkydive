# Result card: keep the original user input visible (2026-12-27)

> **Motion update (2026-12-27):** the result card's entrance, expand/collapse and dismissal now use
> a GPU-composited XAML opacity Storyboard instead of a per-frame native-window Y movement. The
> prompt-row behavior below is unchanged. See
> [popup-crash-lag-fix-2026-12-27.md](popup-crash-lag-fix-2026-12-27.md).

The user's screenshot showed the collapsed result card reading `已打开 浏览器。` while their original
instruction (for example `打开浏览器`) was nowhere on screen. `HudModel.Submit` cleared the editable
`Text` immediately and did not keep the submitted instruction, and `OutputCard` rendered only the
activity/final answer. The command bar itself is hidden while a run is active, so the input looked
lost once the result card appeared.

## Change

- `HudModel.Prompt.cs` adds `LastInstruction`. `HudModel.Submit` stores the instruction after the
  recall check; `NewTask`, `DismissOutput` and the scripted preview reset clear it.
- `OutputCard.Prompt.cs` adds a muted prompt `TextBlock` above the existing header/answer row. It is
  visible in both collapsed and expanded states, wraps to at most two lines with ellipsis, and is
  hidden when there is no instruction. It formats through `Output_Prompt` (`You: {0}` / `你：{0}`).
- `OutputCard.cs` inserts the prompt before the header row and refreshes it from the model on every
  update. The pointer hit-test helpers moved to `OutputCard.HitTest.cs` to keep the original card file
  within the repository's 300-line limit.
- `Output_Prompt` was added to en-US, zh-Hans and zh-Hant resources.
- This keeps the submitted text visible; it does not re-populate the editable command-bar input or
  change the command bar's existing hide-while-running behaviour.

## Verification and deployment

- New static contract: `test/win-output-card.test.js` checks prompt placement, formatting, model
  lifetime and all three localized resources. Its later motion contract was added in
  [popup-crash-lag-fix-2026-12-27.md](popup-crash-lag-fix-2026-12-27.md); the deployed build at
  the time had **10/10 passed** result-card/browser-offer focused tests.
- Node full suite: **1278 tests, 1271 passed, 0 failed, 7 skipped**.
- WinUI Release build: **0 errors** (43 pre-existing analyzer warnings).
- Installed app and repo build DLL SHA-256:
  `0ee2d63e945e33aff78d6fec627c0e650d6a41648b6864f6db16c01d0d4646c3`.
- Background app PID `17060`, service PID `36040`, `/health` started
  `2026-12-26T19:01:27.693Z`, ASR loaded 2026-12-27 03:01:34 local; `/agent/input-policy` returns
  `{mode:"auto", systemInput:"ask"}`. Tray host `codeSkydiveTrayHost_17060` is present and
  `Shell_NotifyIconGetRect` reports the registered icon at `1611,1032,1643,1080`; no visible
  codeSkydive window.
- Pre-deployment backup: `%LOCALAPPDATA%\codeSkydive\backups\pre-prompt-20261227-030054\`.
- CS2 owned the foreground during deployment, so the new prompt row was not popped up for a live
  visual check. Build, tests, installed binary and runtime health were verified.
