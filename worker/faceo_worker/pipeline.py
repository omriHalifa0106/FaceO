"""Image -> faces (normalised boxes + 512-d embeddings) + thumbnail. No I/O besides bytes in/out."""

from __future__ import annotations

import io
import time
from dataclasses import dataclass, field

import numpy as np
from PIL import Image, ImageOps

from .detect import Detector, Face
from .embed import Embedder, align_face
from .models import AURAFACE, YUNET, ensure_model

# Longest side kept for analysis; phone originals (4000 px+) gain nothing beyond this.
MAX_ANALYSIS_SIDE = 2560
THUMB_MAX_SIDE = 480
THUMB_QUALITY = 80


@dataclass
class AnalyzedFace:
    box: dict  # {x, y, w, h} normalised to 0..1 (same shape the app stores today)
    score: float
    embedding: list[float]
    rotation: int
    face: Face  # raw detection (pixels), for debugging / reports


@dataclass
class Analysis:
    width: int  # original (EXIF-corrected) size
    height: int
    faces: list[AnalyzedFace]
    rotation: int
    thumbnail: bytes | None
    timings: dict = field(default_factory=dict)


def load_image(data: bytes) -> Image.Image:
    img = Image.open(io.BytesIO(data))
    img = ImageOps.exif_transpose(img)  # phones store rotation in EXIF
    return img.convert("RGB")


def make_thumbnail(img: Image.Image) -> bytes:
    thumb = img.copy()
    thumb.thumbnail((THUMB_MAX_SIDE, THUMB_MAX_SIDE), Image.Resampling.LANCZOS)
    buf = io.BytesIO()
    thumb.save(buf, "JPEG", quality=THUMB_QUALITY, optimize=True)
    return buf.getvalue()


def _round(v: float, digits: int = 5) -> float:
    return round(min(1.0, max(0.0, float(v))), digits)


class Pipeline:
    def __init__(self, detector: Detector | None = None, embedder: Embedder | None = None):
        self.detector = detector or Detector(ensure_model(YUNET))
        self.embedder = embedder or Embedder(ensure_model(AURAFACE))

    def analyze(self, data: bytes, thumbnail: bool = True, try_rotations: bool = True) -> Analysis:
        t0 = time.perf_counter()
        img = load_image(data)
        width, height = img.size
        work = img.copy()
        work.thumbnail((MAX_ANALYSIS_SIDE, MAX_ANALYSIS_SIDE), Image.Resampling.LANCZOS)
        scale = work.width / width
        bgr = np.ascontiguousarray(np.asarray(work)[:, :, ::-1])
        t1 = time.perf_counter()

        det = self.detector.detect(bgr, try_rotations=try_rotations)
        t2 = time.perf_counter()

        crops = [align_face(bgr, f.landmarks) for f in det.faces]
        embeddings = self.embedder.embed_aligned(crops)
        t3 = time.perf_counter()

        thumb = make_thumbnail(img) if thumbnail else None
        t4 = time.perf_counter()

        wh = np.array([work.width, work.height, work.width, work.height], np.float32)
        faces = []
        for f, e in zip(det.faces, embeddings):
            b = f.box / wh
            faces.append(
                AnalyzedFace(
                    box={"x": _round(b[0]), "y": _round(b[1]), "w": _round(b[2]), "h": _round(b[3])},
                    score=round(f.score, 4),
                    embedding=[round(float(v), 6) for v in e],
                    rotation=f.rotation,
                    face=f,
                )
            )
        return Analysis(
            width=width,
            height=height,
            faces=faces,
            rotation=det.rotation,
            thumbnail=thumb,
            timings={
                "decode": t1 - t0,
                "detect": t2 - t1,
                "embed": t3 - t2,
                "thumbnail": t4 - t3,
                "total": t4 - t0,
                "passes": det.passes,
                "analysis_scale": scale,
            },
        )
