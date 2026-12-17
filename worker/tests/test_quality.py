import io

import numpy as np
from PIL import Image, ImageFilter

from faceo_worker.quality import dhash64, hamming64, quality_score, small_gray


def scene(seed: int, size=(800, 600)) -> Image.Image:
    """A synthetic 'photo': smooth gradients plus random shapes, deterministic per seed."""
    rng = np.random.default_rng(seed)
    w, h = size
    yy, xx = np.mgrid[0:h, 0:w]
    base = (xx * rng.uniform(0.1, 0.3) + yy * rng.uniform(0.1, 0.3)) % 256
    img = np.stack([base, np.roll(base, 50, axis=1), np.roll(base, 90, axis=0)], axis=-1)
    for _ in range(25):
        x, y = rng.integers(0, w - 80), rng.integers(0, h - 80)
        img[y:y + rng.integers(20, 80), x:x + rng.integers(20, 80)] = rng.integers(0, 256, 3)
    return Image.fromarray(img.astype(np.uint8))


def jpeg(img: Image.Image, quality: int) -> Image.Image:
    buf = io.BytesIO()
    img.save(buf, "JPEG", quality=quality)
    return Image.open(io.BytesIO(buf.getvalue())).convert("RGB")


def h(img):
    return dhash64(small_gray(img))


def test_hash_is_stable_and_fits_bigint():
    a = scene(1)
    assert h(a) == h(a)
    assert -(1 << 63) <= h(a) < (1 << 63)


def test_recompressed_or_resized_copy_is_near():
    a = scene(1)
    assert hamming64(h(a), h(jpeg(a, 60))) <= 4
    assert hamming64(h(a), h(a.resize((400, 300)))) <= 4


def test_different_scene_is_far():
    assert hamming64(h(scene(1)), h(scene(2))) >= 16


def test_blur_lowers_quality():
    a = scene(3)
    sharp = quality_score(small_gray(a))
    blurred = quality_score(small_gray(a.filter(ImageFilter.GaussianBlur(4))))
    assert 0.0 <= blurred < sharp <= 1.0


def test_tiny_image_scores_zero():
    assert quality_score(Image.new("L", (2, 2))) == 0.0
