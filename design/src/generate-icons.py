#!/usr/bin/env python3
"""Generate the codeSkydive macOS icons and brand images from the current mark.

The master is design/icon/codeSkydive-mark.png (the blue-violet codeSkydive mark).
Run from the repository root:

    python design/src/generate-icons.py
"""
from __future__ import annotations

import io
import struct
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parents[2]
ICON = ROOT / "design" / "icon"
GLYPH = ROOT / "design" / "glyph"
MENUBAR = ROOT / "design" / "menubar"
DMG = ROOT / "design" / "dmg"

MARK = Image.open(ICON / "codeSkydive-mark.png").convert("RGBA")
if MARK.size != (1024, 1024):
    MARK = MARK.resize((1024, 1024), Image.Resampling.LANCZOS)

INK = (11, 27, 51, 255)
DARK = (12, 22, 42, 255)
BLUE = (41, 103, 255, 255)


def rounded_mask(size: int, radius: int) -> Image.Image:
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, size - 1, size - 1), radius=radius, fill=255)
    return mask


def tile(light: bool, size: int = 1024) -> Image.Image:
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    fill = (255, 255, 255, 255) if light else DARK
    body = Image.new("RGBA", (size, size), fill)
    body.putalpha(rounded_mask(size, 190))
    canvas.alpha_composite(body)

    # A very light blue edge keeps the light tile distinct on white surfaces.
    edge = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    ImageDraw.Draw(edge).rounded_rectangle(
        (2, 2, size - 3, size - 3), radius=188, outline=(190, 211, 255, 150), width=3
    )
    canvas.alpha_composite(edge)

    inner = int(size * (0.88 if light else 0.84))
    mark = MARK.resize((inner, inner), Image.Resampling.LANCZOS)
    canvas.alpha_composite(mark, ((size - inner) // 2, (size - inner) // 2))
    return canvas


def save_png(image: Image.Image, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    image.save(path, format="PNG", optimize=True)


def icns_bytes(image: Image.Image) -> bytes:
    sizes = [
        ("icp4", 16), ("icp5", 32), ("icp6", 64), ("ic07", 128), ("ic08", 256),
        ("ic09", 512), ("ic10", 1024), ("ic11", 32), ("ic12", 64), ("ic13", 256), ("ic14", 512),
    ]
    chunks = bytearray()
    for kind, px in sizes:
        buf = io.BytesIO()
        image.resize((px, px), Image.Resampling.LANCZOS).save(buf, format="PNG")
        data = buf.getvalue()
        chunks += kind.encode("ascii") + struct.pack(">I", 8 + len(data)) + data
    return b"icns" + struct.pack(">I", 8 + len(chunks)) + bytes(chunks)


def companion(size: int) -> Image.Image:
    canvas = Image.new("RGBA", (1024, 1024), (0, 0, 0, 0))
    ImageDraw.Draw(canvas).ellipse((56, 56, 968, 968), fill=DARK)
    inner = MARK.resize((800, 800), Image.Resampling.LANCZOS)
    canvas.alpha_composite(inner, (112, 112))
    return canvas.resize((size, size), Image.Resampling.LANCZOS)


def menu_bar(size: int) -> Image.Image:
    alpha = MARK.getchannel("A")
    mask = Image.new("L", MARK.size, 0)
    mask.paste(alpha)
    black = Image.new("RGBA", MARK.size, (0, 0, 0, 0))
    black.putalpha(mask)
    return black.resize((size, size), Image.Resampling.LANCZOS)


def font(size: int, bold: bool = False) -> ImageFont.FreeTypeFont:
    candidates = [
        Path(r"C:\Windows\Fonts\seguisb.ttf") if bold else Path(r"C:\Windows\Fonts\segoeui.ttf"),
        Path(r"C:\Windows\Fonts\arialbd.ttf") if bold else Path(r"C:\Windows\Fonts\arial.ttf"),
        Path("/System/Library/Fonts/SFNS.ttf"),
    ]
    for candidate in candidates:
        if candidate.exists():
            try:
                return ImageFont.truetype(str(candidate), size)
            except OSError:
                pass
    return ImageFont.load_default()


def dmg_background(scale: int) -> Image.Image:
    width, height = 660 * scale, 420 * scale
    image = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    top, bottom = (247, 250, 255, 255), (229, 240, 255, 255)
    draw = ImageDraw.Draw(image)
    for y in range(height):
        t = y / max(1, height - 1)
        colour = tuple(round(top[i] + (bottom[i] - top[i]) * t) for i in range(3)) + (255,)
        draw.line([(0, y), (width, y)], fill=colour)

    # Faint mark as a background watermark, clear of the two drop targets.
    watermark = MARK.resize((190 * scale, 190 * scale), Image.Resampling.LANCZOS)
    wash = Image.new("RGBA", watermark.size, (255, 255, 255, 0))
    watermark.putalpha(watermark.getchannel("A").point(lambda a: int(a * 0.17)))
    image.alpha_composite(watermark, (width - watermark.width - int(36 * scale), int(22 * scale)))

    title_font = font(34 * scale, bold=True)
    subtitle_font = font(15 * scale)
    draw.text((width // 2, int(26 * scale)), "codeSkydive", font=title_font, fill=INK, anchor="ma")
    draw.text(
        (width // 2, int(70 * scale)),
        "Local computer use for any MCP agent",
        font=subtitle_font, fill=(83, 101, 127, 255), anchor="ma",
    )

    # The installer layout places the app at x=170 and Applications at x=490 on a 660 pt canvas.
    y = (420 - 214) * scale
    x0, x1 = 250 * scale, 410 * scale
    draw.line([(x0, y), (x1 - 18 * scale, y)], fill=BLUE, width=5 * scale)
    draw.polygon(
        [(x1, y), (x1 - 20 * scale, y - 12 * scale), (x1 - 20 * scale, y + 12 * scale)],
        fill=BLUE,
    )
    draw.text(
        (width // 2, int(365 * scale)),
        "Drag codeSkydive into Applications",
        font=font(14 * scale), fill=(83, 101, 127, 255), anchor="ma",
    )
    return image


def main() -> None:
    light = tile(True)
    dark = tile(False)
    save_png(light, ICON / "codeSkydive-1024.png")
    save_png(light, ICON / "codeSkydive-open-1024.png")
    save_png(light, ICON / "codeSkydive-open-light.png")
    save_png(dark, ICON / "codeSkydive-open-dark.png")
    save_png(light, ICON / "codeSkydive-tile-light.png")
    save_png(dark, ICON / "codeSkydive-tile-dark.png")

    iconset = ICON / "AppIcon.appiconset"
    for base in (16, 32, 128, 256, 512):
        for scale in (1, 2):
            name = f"icon_{base}x{base}.png" if scale == 1 else f"icon_{base}x{base}@2x.png"
            save_png(light.resize((base * scale, base * scale), Image.Resampling.LANCZOS), iconset / name)
    (ICON / "codeSkydive.icns").write_bytes(icns_bytes(light))
    (ICON / "codeSkydive-open.icns").write_bytes(icns_bytes(light))

    for size in (64, 128, 256):
        save_png(companion(size), GLYPH / f"companion-{size}.png")
    save_png(menu_bar(18), MENUBAR / "MenuBarTemplate.png")
    save_png(menu_bar(36), MENUBAR / "MenuBarTemplate@2x.png")
    for scale, suffix in ((1, ""), (2, "@2x")):
        save_png(dmg_background(scale), DMG / f"background{suffix}.png")
    print("generated codeSkydive macOS icon, companion, menu-bar and DMG assets")


if __name__ == "__main__":
    main()
