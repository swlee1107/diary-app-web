"""Generate PWA icons from the favicon's design (notebook on rounded square).

Draws at 1024 px with PIL (no SVG rasterizer dependency) and exports:
  public/icons/pwa-192.png, public/icons/pwa-512.png,
  public/icons/pwa-maskable-512.png (subject inside the 80% safe zone).

Usage: python scripts/make_icons.py
"""

from __future__ import annotations

from pathlib import Path

from PIL import Image, ImageDraw

# 64-space favicon geometry scaled up; colors from src/app.css --accent etc.
BG = (74, 111, 165, 255)        # #4a6fa5
SPINE = (44, 74, 115, 255)      # #2c4a73
PAPER = (255, 255, 255, 255)
LINE = (185, 201, 221, 255)     # #b9c9dd

SIZE = 1024
S = SIZE / 64  # scale from the 64-unit viewBox


def rounded_px(draw: ImageDraw.ImageDraw, box_px: tuple[float, float, float, float], radius_px: float, fill: tuple[int, int, int, int]) -> None:
    draw.rounded_rectangle(box_px, radius=radius_px, fill=fill)


def draw_notebook(canvas: Image.Image, offset: tuple[float, float], scale: float) -> None:
    """Draw the favicon's notebook motif; offset/scale in 64-space units."""
    layer = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(layer)
    cx, cy = offset

    def t(x: float, y: float) -> tuple[float, float]:
        return (cx + x * scale * S, cy + y * scale * S)

    def rbox(x0: float, y0: float, x1: float, y1: float) -> tuple[float, float, float, float]:
        p0, p1 = t(x0, y0), t(x1, y1)
        return (p0[0], p0[1], p1[0], p1[1])

    rounded_px(draw, rbox(19, 13, 48, 51), 4 * S, PAPER)
    rounded_px(draw, rbox(13, 11, 22, 53), 4.5 * S, SPINE)
    for y in (26, 34, 42):
        x_end = 37 if y == 42 else 42
        p0, p1 = t(29, y), t(x_end, y)
        draw.line((p0, p1), fill=LINE, width=max(2, int(2.5 * S * scale)))
    canvas.alpha_composite(layer)


def base_icon(size: int) -> Image.Image:
    img = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    rounded_px(draw, (4 * S, 4 * S, 60 * S, 60 * S), 12 * S, BG)
    draw_notebook(img, (0, 0), 1.0)
    return img.resize((size, size), Image.LANCZOS)


def maskable_icon(size: int) -> Image.Image:
    # Full-bleed background; subject shrunk to 80% and centered so its
    # corners stay inside the maskable safe zone for circles/squircles.
    img = Image.new("RGBA", (SIZE, SIZE), BG)
    subject = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    draw = ImageDraw.Draw(subject)
    scale = 0.8
    off_x = (32 - (13 + 48) / 2 * scale) * S
    off_y = (32 - (11 + 53) / 2 * scale) * S
    draw_notebook(subject, (off_x, off_y), scale)
    img.alpha_composite(subject)
    return img.resize((size, size), Image.LANCZOS)


def main() -> None:
    out = Path(__file__).resolve().parent.parent / "public" / "icons"
    out.mkdir(parents=True, exist_ok=True)
    base_icon(192).save(out / "pwa-192.png")
    base_icon(512).save(out / "pwa-512.png")
    maskable_icon(512).save(out / "pwa-maskable-512.png")
    print(f"wrote icons to {out}")


if __name__ == "__main__":
    main()
