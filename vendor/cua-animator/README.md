# DSH CUA animation runtime (vendored)

This directory carries the Windows native animator from DeepSeek Harness's
`@deepseek-ai/dsh-cua-animations` package, version `0.4.0-rc.1` (MIT License), rebuilt with the
taskbar size-floor, fast-motion and capture-visible changes recorded in [`PATCH.md`](PATCH.md).
It is the implementation of the computer-use feedback UI: the virtual pointer and its
press/ripple, drag and tether animation, the cobalt target-window border, the hint pill, and
their presence/timeout lifecycle. The pointer, border and hint are deliberately capturable so
OBS and Windows screen recordings include the complete animation.

The executable is renamed from `dsh-cua-animator.exe` to `codeskydive-cua-animator.exe` and
its matching configuration file is renamed with it. The machine code and dependencies were
rebuilt from the upstream `native/windows` source with the patches in `PATCH.md`; the
rest of the files are those packaged by DSH Desktop. The build record is kept in
`codeskydive-cua-animator.json`.

- Upstream: https://github.com/deepseek-ai/deepseek-harness
- Package: `@deepseek-ai/dsh-cua-animations`
- Version: `0.4.0-rc.1`
- License: MIT, Copyright (c) 2026 DeepSeek (see `LICENSE`)
- Original executable SHA-256: `fe9a5441335bbd7570e66c220f98322b2af55880e467ff9d7f47c3c1d9a954df`
  (the original build record; the renamed file's hash is recorded in the release notes)
- Runtime: .NET Framework 4.8 WPF + Direct3D 12 (included with supported Windows versions)

The animator reads UTF-8 JSON lines on stdin. codeSkydive sends `configure`, `point`,
`settle`, `hint`, `clear` and `watch`/`unwatch` commands; each line carries a numeric id and
receives a one-line reply on stdout. The protocol and visual rules are the upstream ones apart
from the faster travel/cooldown in `PATCH.md`.
Some diagnostics or default strings still say `dsh-cua-animator` internally, but the visible
hint pill is configured by codeSkydive (`codeSkydive is operating` / `操作中`).

The main application launches this animator only when it needs to draw feedback, and falls
back to the existing `codeskydive-native.exe --animator` and in-process cursor paths when the
binary cannot start (for example on Windows without .NET Framework 4.8).

The C# integration lives in `app-win/src/codeSkydive.Win/Companion/DshCuaAnimatorClient.cs`
and `CursorCompanion.cs`. The JS step producer adds the target window handle and relative
target so the animator can draw the border around the exact window and place the pointer at
the real action point.
