"""Near-duplicate hash and a simple quality score for a photo. Pure functions, no I/O.

* dhash64: 64-bit difference hash. Burst shots and re-uploads of the same
  moment land a few bits apart; different scenes ~32 bits apart. Returned as a
  signed int64 so it fits a Postgres bigint (Hamming distance is computed there).
* quality_score: 0..1, mostly sharpness (variance of the Laplacian), a little
  exposure (share of crushed blacks / blown highlights). Used to pick the best
  shot of a near-duplicate group and to sort "best first". Not an aesthetic
  judgement: it prefers the in-focus, well-exposed frame of the same moment.
"""

from __future__ import annotations

import math

import numpy as np
from PIL import Image

QUALITY_SIDE = 512  # analysis size: enough to tell focus apart, cheap to compute
SHARP_REFERENCE = 1500.0  # Laplacian variance (at QUALITY_SIDE) that already counts as fully sharp


def small_gray(img: Image.Image, side: int = QUALITY_SIDE) -> Image.Image:
    gray = img.convert("L")
    gray.thumbnail((side, side), Image.Resampling.BILINEAR)
    return gray


def dhash64(gray: Image.Image) -> int:
    """Difference hash of a grayscale image (9x8 -> 64 bits), as a signed 64-bit int."""
    px = np.asarray(gray.resize((9, 8), Image.Resampling.LANCZOS), dtype=np.int16)
    bits = (px[:, 1:] > px[:, :-1]).flatten()
    value = 0
    for bit in bits:
        value = (value << 1) | int(bit)
    return value - (1 << 64) if value >= (1 << 63) else value


def hamming64(a: int, b: int) -> int:
    return bin((a ^ b) & ((1 << 64) - 1)).count("1")


def quality_score(gray: Image.Image) -> float:
    a = np.asarray(gray, dtype=np.float32)
    if a.shape[0] < 3 or a.shape[1] < 3:
        return 0.0
    lap = 4 * a[1:-1, 1:-1] - a[:-2, 1:-1] - a[2:, 1:-1] - a[1:-1, :-2] - a[1:-1, 2:]
    sharp = min(1.0, math.log1p(float(lap.var())) / math.log1p(SHARP_REFERENCE))
    clipped = float(((a < 6) | (a > 249)).mean())
    exposure = 1.0 - min(1.0, clipped * 2.0)
    return round(0.85 * sharp + 0.15 * exposure, 4)
