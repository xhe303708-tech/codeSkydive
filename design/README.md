# codeSkydive mark and icons

The current codeSkydive mark is the blue-violet flower/play mark in
[`icon/codeSkydive-mark.png`](icon/codeSkydive-mark.png). It is the single source for the macOS icons,
menu-bar template, cursor companion, Windows icon copy and website artwork.

All rendered assets are generated from that master. Do not edit the generated PNGs by hand.

## Generate

```powershell
python design/src/generate-icons.py
```

The script needs Python 3 and Pillow. It writes:

| Path | Contents | Used by |
|---|---|---|
| `icon/codeSkydive-1024.png`, `icon/codeSkydive.icns` | Current rounded application icon | macOS app bundle, README |
| `icon/codeSkydive-open-light.png`, `icon/codeSkydive-open-dark.png`, `icon/codeSkydive-open.icns` | Light/dark tile and open-state icon | Dock tile states |
| `icon/codeSkydive-tile-light.png`, `icon/codeSkydive-tile-dark.png` | Light/dark tiles for in-app surfaces | Settings and status surfaces |
| `icon/AppIcon.appiconset/` | 16 to 512 pt at @1x and @2x | macOS asset catalog |
| `glyph/companion-64.png`, `companion-128.png`, `companion-256.png` | Cursor companion tile | Cursor companion and run badge |
| `menubar/MenuBarTemplate.png`, `MenuBarTemplate@2x.png` | Monochrome menu-bar template | macOS status item |
| `dmg/background.png`, `dmg/background@2x.png` | Disk-image window background | `app/dmg.sh` |

The application bundle copies `codeSkydive.icns` as `AppIcon.icns` when no Icon Composer document is present,
and copies the menu-bar/companion images from `design/`. The DMG layout constants are in
[`src/dmg-layout.js`](src/dmg-layout.js).

## Originality and attribution

The mark and its rendered assets are part of codeSkydive. Third-party components and their licenses are listed in
[`NOTICE.md`](../NOTICE.md).
