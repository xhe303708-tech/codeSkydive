# HUD motion, click-to-fold and browser cursor click (2026-12-27)

Follow-up to the expanded output-card screenshot: the card needed motion for every state change, a
visible user-controlled fold affordance, and a visible virtual cursor approach/click when a local
fast path opens the browser.

> **Cursor UI superseded (2026-12-27 01:52 CST):** the lightweight cursor click described below was
> replaced as the primary path by the complete vendored DSH CUA animator (pointer, press/ripple, drag,
> cobalt window border and hint pill). See [dsh-cua-ui-port-2026-12-27.md](dsh-cua-ui-port-2026-12-27.md).
> **Output-card motion superseded (2026-12-27 03:43 CST):** the per-frame Y movement described in
> “Output card motion” below was replaced by a GPU-composited XAML opacity Storyboard. That section
> is historical; click-to-fold and the browser cursor click behavior remain as described. See
> [popup-crash-lag-fix-2026-12-27.md](popup-crash-lag-fix-2026-12-27.md).

## Output card motion

Implemented in `app-win/src/codeSkydive.Win/CommandBar/OutputFloat.Motion.cs`, wired from
`OutputFloat.cs` and `OutputExpiry.cs`.

- **Entrance:** `PlayAppearMotion()` starts at 0.05 opacity and slides the whole window up 10 px,
  settling over 220 ms with cubic ease-out.
- **Expand / collapse:** `PlayLayoutMotion(opening)` fades from 0.28 and settles 6 px in the direction
  of travel over 180 ms; it runs after the new card bounds are applied.
- **Dismissal:** `BeginVanish()` fades the card to 0 while sliding down 8 px, then hides the window
  through the existing `Vanish()` cleanup (140 ms). Expiry fades go through `FadeFrame`, so the fade
  also carries the window Y offset rather than leaving a half-faded rectangle.
- **No exposed gap:** only opacity and the whole native window's Y position animate. The rounded
  native region is still applied to the full card, so no dark backing can appear at the moving edge.
- Motion is skipped immediately when `SkydiveMotion.Enabled` is false, quiet mode is active, or game
  focus is active; `StopMotionOnHide()` / `CancelMotion()` reset opacity and Y on hide or new show.

## Click-to-fold affordance

Implemented in `app-win/src/codeSkydive.Win/CommandBar/OutputCard.cs`.

- The header chevron is always visible on finished, failed, running and idle cards, and its click
  toggles the expanded transcript as before.
- A press/release on non-button card or header blank space toggles fold at most once, preserving the
  existing window-drag threshold and button handlers.
- A tap that starts directly over transcript text is ignored so text selection still works; the
  close button still dismisses and does not fold.
- Local fast-open/web synthetic click steps (`agent_id` beginning `local-`) update the HUD activity
  line but are not added to the expanded transcript, leaving it to the final answer.

## Browser virtual cursor click

Implemented in `src/agent/local-visual.js`, with callers in `src/agent/fast-open.js` and
`src/agent/fast-web.js`.

- After the app/browser window exists, the local path resolves that window's frame and computes a
  point near the top strip of the opened window.
- The HUD receives an `approach` event (`agent: codeSkydive`) followed by a `step`/`click` event at
  the target point. For fast-web, the approach is emitted before opening and the click only after the
  page open is confirmed; failed or stopped runs do not claim a successful click.
- Local fast paths still open the browser/app programmatically for speed. This is a **visual virtual
  cursor click** drawn by the HUD/animator, not a physical `SendInput` click and not a substitute for
  page interaction; it produces the visible pointer glide and click ripple without blocking on a
  real mouse click.

## Verification and deployment

- Focused Node tests: `voice-loop-early.test.js` + `voice-loop-fastweb.test.js` -> 13/13 passed,
  including approach-before-open and click-after-confirmation ordering.
- Card contracts: `win-output-card.test.js` + `win-browser-offer.test.js` -> 9/9 passed, including
  always-visible chevron, tap-to-toggle, motion methods and call sites.
- Full Node suite: **1267 tests, 1260 passed, 0 failed, 7 skipped**, exit 0, with the deployed service
  running; app and service remained healthy after the suite.
- WinUI Release build/publish: **0 errors**, 43 pre-existing warnings. The updated app DLL SHA-256 is
  `4d7030659091073e75bdfd796985586eeeabdb6804465d4043226d4bcadcd7fe`, matching the installed app,
  `app-win\build` and the build output. The helper is unchanged at `39d46e70...` (already includes the
  out-of-process animator).
- Deployed app: installed `codeSkydive.exe --background` PID 36360; Node service PID 42128 on
  `127.0.0.1:18790`; ASR preloaded at 2026-12-27 01:23:24 local time; `/health`
  healthy; `/agent/input-policy` returns `{mode:"auto", systemInput:"ask"}`; no visible codeSkydive
  windows. Pre-deployment backup:
  `%LOCALAPPDATA%\codeSkydive\backups\pre-motion-20261227-012042\`.
- Live visual inspection was intentionally not performed while CS2 owned the foreground, because the
  HUD must stay hidden during gameplay. Motion math, event contracts, build and the real deployed
  backend are verified; the next non-game HUD run should confirm the visual feel and cursor ripple.
