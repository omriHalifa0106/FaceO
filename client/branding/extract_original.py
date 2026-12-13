"""Clean the original FaceO logo photo (source/original-photo.png).

Crops the white card out of the photo, removes the paper background and grid
lines, and writes transparent PNGs:
    source/o-faces.png   the "O" made of faces (app icon art)
    source/wordmark.png  the "FaceO" lettering
generate_icons.py builds every icon from these. Coordinates are for this
specific photo; replace the outputs directly if a clean original turns up.
"""
from collections import deque
from pathlib import Path

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
SRC = HERE / "source" / "original-photo.png"
CARD = (132, 4, 542, 616)          # the white card inside the photo
O_BOX = (41, 45, 376, 424)         # in card coordinates
TEXT_BOX = (27, 468, 393, 555)
NAVY = np.array([26, 21, 62])
GREEN = np.array([18, 163, 78])


def light(px: np.ndarray) -> np.ndarray:
    """Paper and grid lines: bright and almost grey."""
    mn, mx = px.min(2), px.max(2)
    return (mn >= 200) & (mx - mn <= 30)


def flood(mask: np.ndarray, seeds) -> np.ndarray:
    """Pixels of `mask` 4-connected to any seed."""
    h, w = mask.shape
    out = np.zeros_like(mask)
    q = deque(s for s in seeds if mask[s])
    for s in q:
        out[s] = True
    while q:
        y, x = q.popleft()
        for ny, nx in ((y + 1, x), (y - 1, x), (y, x + 1), (y, x - 1)):
            if 0 <= ny < h and 0 <= nx < w and mask[ny, nx] and not out[ny, nx]:
                out[ny, nx] = True
                q.append((ny, nx))
    return out


def unblend(px: np.ndarray, ink: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Alpha + colour of `ink` drawn over white that produced `px`."""
    a = np.clip(((255 - px) / np.maximum(255 - ink, 1)).max(-1), 0, 1)
    return a, np.broadcast_to(ink, px.shape)


def near(mask: np.ndarray, r: int) -> np.ndarray:
    out = mask.copy()
    for dy in range(-r, r + 1):
        for dx in range(-r, r + 1):
            out |= np.roll(np.roll(mask, dy, 0), dx, 1)
    return out


def save_rgba(rgb: np.ndarray, alpha: np.ndarray, path: Path) -> None:
    img = np.dstack([np.clip(rgb, 0, 255), np.clip(alpha * 255, 0, 255)]).astype(np.uint8)
    im = Image.fromarray(img, "RGBA")
    im = im.crop(im.getbbox())
    im.save(path, optimize=True)
    print(f"{path.relative_to(HERE)} {im.size}")


def main() -> None:
    card = np.array(Image.open(SRC).convert("RGB").crop(CARD)).astype(float)

    # --- the O: paper outside it and inside its hole becomes transparent ---
    x0, y0, x1, y1 = O_BOX
    pad = 6
    o = card[y0 - pad : y1 + pad, x0 - pad : x1 + pad]
    h, w, _ = o.shape
    lt = light(o)
    border = [(0, x) for x in range(w)] + [(h - 1, x) for x in range(w)] + [(y, 0) for y in range(h)] + [(y, w - 1) for y in range(h)]
    bg = flood(lt, border) | flood(lt, [(h // 2, w // 2)])  # outside + the hole
    alpha = np.where(bg, 0.0, 1.0)
    rgb = o.copy()
    # Soft edge: pixels by the background are outline ink blended with paper.
    edge = near(bg, 2) & ~bg
    a, c = unblend(o, NAVY)
    alpha[edge] = a[edge]
    rgb[edge] = np.where(a[edge, None] > 0.85, o[edge], c[edge])
    # Background pixels touching the outline also carry a little ink.
    soft = bg & near(~bg, 1)
    alpha[soft] = np.minimum(a[soft], 0.5)
    rgb[soft] = c[soft]
    save_rgba(rgb, alpha, HERE / "source" / "o-faces.png")

    # --- the wordmark: navy "Face" + green "O" on paper ---
    x0, y0, x1, y1 = TEXT_BOX
    t = card[y0 - 4 : y1 + 4, x0 - 4 : x1 + 4]
    green = (t[:, :, 1] > t[:, :, 0] + 25) & (t[:, :, 1] > t[:, :, 2] + 10)
    ink = np.where(green[..., None], GREEN, NAVY)
    a = np.clip(((255 - t) / np.maximum(255 - ink, 1)).max(-1), 0, 1)
    a[a < 0.12] = 0  # grid lines
    save_rgba(ink.astype(float), a, HERE / "source" / "wordmark.png")


if __name__ == "__main__":
    main()
