# Local taskbar, fast-motion and capture patches

Source: `@deepseek-ai/dsh-cua-animations` `0.4.0-rc.1`, `native/windows/animator/Win32.cs`.
The minimum feedback height on Windows 11's primary taskbar:

```diff
- internal bool CanShowFeedback(double scale) => scale > 0 && Width >= 80 * scale && Height >= 80 * scale;
+ internal bool CanShowFeedback(double scale) => scale > 0 && Width >= 80 * scale && Height >= 40 * scale;
```

Windows 11's primary taskbar is 48 physical pixels tall at 100% (scaled with DPI). Upstream
DSH hid the pointer and window border on targets shorter than 80 px, so a taskbar action had
no DSH feedback. Lowering only the height floor lets the same DSH pointer/border render on the
taskbar without introducing a second cursor UI. Width still requires 80 px.

Source: the same package's `native/windows/animator/PointerMotion.cs`. codeSkydive dispatches
the real input as soon as the `point` instruction is written, so the pointer is feedback rather
than a gate. The visible motion is shortened to match that millisecond-level response:

```diff
- return 0.4 * Math.Min(1.65, Math.Max(0.4, 0.45 + 0.55 * Math.Sqrt(distance / 320)));
+ return 0.14 * Math.Min(1.65, Math.Max(0.4, 0.45 + 0.55 * Math.Sqrt(distance / 320)));
...
- pressed ? Math.Max(0, Math.Max(0, releaseDelay) + 0.2 - elapsed) : 0;
+ pressed ? Math.Max(0, Math.Max(0, releaseDelay) + 0.06 - elapsed) : 0;
```

A head move now takes 56-231 ms instead of 160-660 ms, and a click's ripple no longer holds the
next pointer move for 200 ms after its release. The press ripple itself keeps the upstream
timing and look.

## Capturable feedback for screen recordings

Source: the same package's `native/windows/animator/WindowBorder.cs` and
`native/windows/animator/WindowFeedback.cs`. Upstream marks the border, hint pill and pointer
windows with `WDA_EXCLUDEFROMCAPTURE` (`0x11`), so OBS display capture, Windows screen recording
and screenshot tools omit the complete CUA animation even though it is visible on screen.
codeSkydive uses the same animation as visible product UI and needs it in recorded demos, so the
local build sets `WDA_NONE` (`0`) on all three windows:

```diff
- else if (!SetWindowDisplayAffinity(Handle, 0x11))
+ else if (!SetWindowDisplayAffinity(Handle, 0))
```

```diff
- if (!SetWindowDisplayAffinity(HintSource.Handle, 0x11))
+ if (!SetWindowDisplayAffinity(HintSource.Handle, 0))
...
- if (!SetWindowDisplayAffinity(PointerSource.Handle, 0x11))
+ if (!SetWindowDisplayAffinity(PointerSource.Handle, 0))
```

These windows contain only codeSkydive's pointer, press/ripple, target border and operating hint;
they carry no user content. The HUD, output card and Windows launch intro in codeSkydive already
stay capturable, so recordings now match what the user sees.

The rebuilt executable keeps the upstream assembly and is renamed to
`codeskydive-cua-animator.exe` with its matching `.config`. The source is MIT licensed; see
`LICENSE`.
