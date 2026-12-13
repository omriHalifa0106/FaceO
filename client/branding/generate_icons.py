"""Generate every app/web icon and the Android splash from the FaceO logo.

    python client/branding/generate_icons.py      (needs Pillow)

Inputs (made from the original logo photo by extract_original.py):
    source/o-faces.png   the "O" made of faces, transparent
    source/wordmark.png  the "FaceO" lettering, transparent
Outputs are committed, so this only needs re-running when the logo changes.
"""
from __future__ import annotations

from pathlib import Path

from PIL import Image, ImageDraw

HERE = Path(__file__).resolve().parent
CLIENT = HERE.parent
RES = CLIENT / "android" / "app" / "src" / "main" / "res"
PUBLIC = CLIENT / "public"
WHITE = (255, 255, 255, 255)


def fit(img: Image.Image, box: int) -> Image.Image:
    """Scale so the longer side is `box` px."""
    scale = box / max(img.size)
    return img.resize((max(1, round(img.width * scale)), max(1, round(img.height * scale))), Image.LANCZOS)


def on_canvas(art: Image.Image, size: tuple[int, int], art_box: int, bg=None, shape: str = "square") -> Image.Image:
    """Centre `art` (longer side art_box) on a canvas; bg None = transparent."""
    w, h = size
    canvas = Image.new("RGBA", size, (0, 0, 0, 0))
    if bg is not None:
        if shape == "circle":
            big = Image.new("L", (w * 4, h * 4), 0)  # drawn large for a smooth edge
            ImageDraw.Draw(big).ellipse((0, 0, w * 4 - 1, h * 4 - 1), fill=255)
            canvas.paste(Image.new("RGBA", size, bg), (0, 0), big.resize(size, Image.LANCZOS))
        else:
            canvas.paste(Image.new("RGBA", size, bg), (0, 0))
    a = fit(art, art_box)
    canvas.alpha_composite(a, ((w - a.width) // 2, (h - a.height) // 2))
    return canvas


def full_logo(o: Image.Image, word: Image.Image) -> Image.Image:
    """The O above the wordmark, as in the original artwork."""
    scale = o.width * 1.1 / word.width
    word = word.resize((round(word.width * scale), round(word.height * scale)), Image.LANCZOS)
    gap = round(o.height * 0.12)
    w = max(o.width, word.width)
    img = Image.new("RGBA", (w, o.height + gap + word.height), (0, 0, 0, 0))
    img.alpha_composite(o, ((w - o.width) // 2, 0))
    img.alpha_composite(word, ((w - word.width) // 2, o.height + gap))
    return img


def save(img: Image.Image, path: Path, opaque: bool = False) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    (img.convert("RGB") if opaque else img).save(path, optimize=True)
    print(f"  {path.relative_to(CLIENT)}  {img.width}x{img.height}")


def main() -> None:
    o = Image.open(HERE / "source" / "o-faces.png").convert("RGBA")
    logo = full_logo(o, Image.open(HERE / "source" / "wordmark.png").convert("RGBA"))

    print("Android launcher icons")
    for d, k in {"mdpi": 1, "hdpi": 1.5, "xhdpi": 2, "xxhdpi": 3, "xxxhdpi": 4}.items():
        legacy = round(48 * k)
        save(on_canvas(o, (legacy, legacy), round(legacy * 0.80), WHITE), RES / f"mipmap-{d}" / "ic_launcher.png")
        save(on_canvas(o, (legacy, legacy), round(legacy * 0.70), WHITE, "circle"), RES / f"mipmap-{d}" / "ic_launcher_round.png")
        # Adaptive foreground: 108dp canvas; launchers may crop to a 66dp circle.
        fg = round(108 * k)
        save(on_canvas(o, (fg, fg), round(fg * 0.52)), RES / f"mipmap-{d}" / "ic_launcher_foreground.png")

    print("Android splash")
    for f in sorted(RES.glob("drawable*/splash.png")):
        with Image.open(f) as old:
            size = old.size
        save(on_canvas(logo, size, round(min(size) * 0.5), WHITE), f, opaque=True)

    print("Web")
    save(on_canvas(o, (64, 64), 64), PUBLIC / "favicon.png")
    save(fit(o, 256), PUBLIC / "logo-o.png")
    save(on_canvas(o, (180, 180), 150, WHITE), PUBLIC / "apple-touch-icon.png", opaque=True)
    # Also used as "maskable": the O stays inside the 80% safe circle.
    for s in (192, 512):
        save(on_canvas(o, (s, s), round(s * 0.72), WHITE), PUBLIC / f"icon-{s}.png", opaque=True)
    save(on_canvas(logo, (1024, 1024), 960), HERE / "logo-full.png")


if __name__ == "__main__":
    main()
