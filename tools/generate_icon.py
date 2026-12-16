#!/usr/bin/env python3
"""Generate the launcher icon locally with Pillow. No external assets.

A cream ledger book (spine on the right, as an Arabic book opens) with
ruled lines and a gold coin, on the app's green. Drawn once at 1024 px and
downscaled, so every density is the same artwork.

Outputs:
  res/mipmap-{m,h,xh,xxh,xxxh}dpi/ic_launcher.png        (API 24/25 + fallback)
  res/mipmap-{m,h,xh,xxh,xxxh}dpi/ic_launcher_round.png
  res/drawable-xxxhdpi/ic_launcher_foreground.png        (adaptive, API 26+)

Usage:  python3 tools/generate_icon.py
"""
from pathlib import Path

from PIL import Image, ImageDraw

GREEN = (11, 93, 59, 255)
GREEN_DARK = (8, 69, 44, 255)
CREAM = (247, 243, 234, 255)
PAPER = (255, 253, 247, 255)
GOLD = (201, 162, 39, 255)
GOLD_LIGHT = (232, 197, 90, 255)
INK = (38, 64, 54, 255)
LINE = (154, 178, 166, 255)
RED = (176, 58, 46, 255)

RES = Path(__file__).resolve().parent.parent / "app/src/main/res"
DENSITIES = {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}


def draw_book(img, scale=1.0):
    """Draw the book centred on a square canvas, scaled about the centre."""
    s = img.width
    d = ImageDraw.Draw(img)

    def x(v):
        return s / 2 + (v - 512) * scale * s / 1024

    def y(v):
        return s / 2 + (v - 512) * scale * s / 1024

    def w(v):
        return max(1, round(v * scale * s / 1024))

    # Cover, slightly larger and darker than the pages.
    d.rounded_rectangle([x(232), y(176), x(792), y(848)], radius=w(46), fill=GREEN_DARK)
    d.rounded_rectangle([x(252), y(196), x(772), y(828)], radius=w(36), fill=CREAM)
    # Pages
    d.rounded_rectangle([x(284), y(228), x(700), y(796)], radius=w(24), fill=PAPER)
    # Spine on the right (Arabic book) in gold
    d.rounded_rectangle([x(700), y(196), x(772), y(828)], radius=w(36), fill=GOLD)
    d.rectangle([x(700), y(232), x(724), y(792)], fill=GOLD)
    # Red margin rule, near the spine
    d.line([x(656), y(252), x(656), y(772)], fill=RED, width=w(7))
    # Ruled ledger lines, with one total line emphasised
    for i, ly in enumerate(range(320, 760, 62)):
        end = 620 if i % 2 == 0 else 540
        d.line([x(330), y(ly), x(end), y(ly)], fill=LINE, width=w(13))
    d.line([x(330), y(738), x(620), y(738)], fill=INK, width=w(16))
    # Gold coin overlapping the lower-left corner
    cx, cy, r = x(268), y(788), w(104)
    d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=GOLD)
    r2 = w(78)
    d.ellipse([cx - r2, cy - r2, cx + r2, cy + r2], fill=GOLD_LIGHT)
    d.line([cx, cy - w(44), cx, cy + w(44)], fill=GREEN_DARK, width=w(15))
    d.line([cx - w(30), cy - w(20), cx + w(30), cy - w(20)], fill=GREEN_DARK, width=w(13))
    d.line([cx - w(30), cy + w(20), cx + w(30), cy + w(20)], fill=GREEN_DARK, width=w(13))
    return img


def square_icon(size=1024):
    img = Image.new("RGBA", (size, size), GREEN)
    d = ImageDraw.Draw(img)
    # Soft disc behind the book so the icon is not a flat block of green.
    r = size * 0.42
    d.ellipse([size / 2 - r, size / 2 - r, size / 2 + r, size / 2 + r],
              fill=(16, 108, 70, 255))
    return draw_book(img)


def round_icon(size=1024):
    img = square_icon(size)
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).ellipse([0, 0, size, size], fill=255)
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.paste(img, (0, 0), mask)
    return out


def adaptive_foreground(size=432):
    # Transparent, artwork inside the adaptive-icon safe zone (~66%).
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    return draw_book(img, scale=0.78)


def main():
    square, rounded = square_icon(), round_icon()
    for density, px in DENSITIES.items():
        folder = RES / f"mipmap-{density}"
        folder.mkdir(parents=True, exist_ok=True)
        square.resize((px, px), Image.LANCZOS).save(folder / "ic_launcher.png")
        rounded.resize((px, px), Image.LANCZOS).save(folder / "ic_launcher_round.png")
        print(folder / "ic_launcher.png", px)
    folder = RES / "drawable-xxxhdpi"
    folder.mkdir(parents=True, exist_ok=True)
    adaptive_foreground().save(folder / "ic_launcher_foreground.png")
    print(folder / "ic_launcher_foreground.png", 432)


if __name__ == "__main__":
    main()
