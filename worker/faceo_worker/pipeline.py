"""Image -> faces (normalised boxes + 512-d embeddings) + thumbnail. No I/O besides bytes in/out."""

from __future__ import annotations

import io
import time
from dataclasses import dataclass, field

import numpy as np
from PIL import Image, ImageOps

from .detect import Detector, Face
from .embed import ARCFACE_TEMPLATE, ALIGNED_SIZE, Embedder, align_face, cosine_distance
from .models import AURAFACE, YUNET, ensure_model
from .quality import dhash64, quality_score, small_gray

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
    # Near-duplicate hash (signed int64) and 0..1 quality; see quality.py
    phash: int | None = None
    quality: float | None = None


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


class FaceInputError(ValueError):
    """The user's input can't give a usable face (shown to the user; `index` = which selfie)."""

    def __init__(self, code: str, message: str, index: int | None = None):
        super().__init__(message)
        self.code = code
        self.index = index


# Enrollment (same rules as the old browser enrollment, on the new model)
MAX_ENROLL_SAMPLES = 5
ENROLL_MIN_SCORE = 0.8
# Selfies of one person must be closer than this to the first one (cosine distance).
ENROLL_MAX_SPREAD = 0.6
# Smallest hand-drawn box (px in the analysed image) worth describing.
MIN_REGION_SIDE = 12


@dataclass
class RegionFace:
    box: dict
    score: float | None
    embedding: list[float]
    # "detected": a face was found in the region; "box": embedded straight from the drawn box
    method: str


def _work_image(data: bytes) -> tuple[Image.Image, np.ndarray]:
    img = load_image(data)
    work = img.copy()
    work.thumbnail((MAX_ANALYSIS_SIDE, MAX_ANALYSIS_SIDE), Image.Resampling.LANCZOS)
    return img, np.ascontiguousarray(np.asarray(work)[:, :, ::-1])


def _box_dict(box_px: np.ndarray, width: int, height: int) -> dict:
    b = box_px / np.array([width, height, width, height], np.float32)
    x, y = _round(b[0]), _round(b[1])
    return {"x": x, "y": y, "w": _round(min(b[2], 1 - x)), "h": _round(min(b[3], 1 - y))}


def _round(v: float, digits: int = 5) -> float:
    return round(min(1.0, max(0.0, float(v))), digits)


class Pipeline:
    def __init__(self, detector: Detector | None = None, embedder: Embedder | None = None):
        self.detector = detector or Detector(ensure_model(YUNET))
        self.embedder = embedder or Embedder(ensure_model(AURAFACE))

    def analyze(self, data: bytes, thumbnail: bool = True, try_rotations: bool = True) -> Analysis:
        t0 = time.perf_counter()
        img, bgr = _work_image(data)
        width, height = img.size
        scale = bgr.shape[1] / width
        t1 = time.perf_counter()

        det = self.detector.detect(bgr, try_rotations=try_rotations)
        t2 = time.perf_counter()

        crops = [align_face(bgr, f.landmarks) for f in det.faces]
        embeddings = self.embedder.embed_aligned(crops)
        t3 = time.perf_counter()

        thumb = make_thumbnail(img) if thumbnail else None
        gray = small_gray(img)
        phash, quality = dhash64(gray), quality_score(gray)
        t4 = time.perf_counter()

        faces = []
        for f, e in zip(det.faces, embeddings):
            faces.append(
                AnalyzedFace(
                    box=_box_dict(f.box, bgr.shape[1], bgr.shape[0]),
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
            phash=phash,
            quality=quality,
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

    def describe_region(self, data: bytes, box: dict) -> RegionFace:
        """Embedding for a face a member boxed by hand (box normalised 0..1, as stored in tags)."""
        _, bgr = _work_image(data)
        h, w = bgr.shape[:2]
        px = np.array([box["x"] * w, box["y"] * h, box["w"] * w, box["h"] * h], np.float32)
        if min(px[2], px[3]) < MIN_REGION_SIDE:
            raise FaceInputError("box_too_small", "The marked area is too small: zoom in and mark the face more closely")

        face = self.detector.detect_in_region(bgr, px)
        if face is not None:
            emb = self.embedder.embed_aligned([align_face(bgr, face.landmarks)])[0]
            return RegionFace(_box_dict(face.box, w, h), round(face.score, 4), [round(float(v), 6) for v in emb], "detected")

        # No detector hit: assume an upright face filling the box and place the
        # alignment template's landmarks in it. Weaker than a real alignment.
        lms = ARCFACE_TEMPLATE / ALIGNED_SIZE * px[2:4] + px[0:2]
        emb = self.embedder.embed_aligned([align_face(bgr, lms)])[0]
        return RegionFace(_box_dict(px, w, h), None, [round(float(v), 6) for v in emb], "box")

    def reference_embedding(self, samples: list[bytes]) -> tuple[list[float], int]:
        """Mean embedding of 1..5 selfies; each must show exactly one clear face of the same person."""
        if not samples:
            raise FaceInputError("no_samples", "Add at least one photo of your face")
        if len(samples) > MAX_ENROLL_SAMPLES:
            raise FaceInputError("too_many_samples", f"Use at most {MAX_ENROLL_SAMPLES} photos")
        embeddings = []
        for i, data in enumerate(samples):
            try:
                faces = self.analyze(data, thumbnail=False).faces
            except FaceInputError:
                raise
            except Exception as err:
                raise FaceInputError("unreadable", "This photo could not be read", i) from err
            if not faces:
                raise FaceInputError("no_face", "No face found. Use a well-lit, front-facing photo.", i)
            if len(faces) > 1:
                raise FaceInputError("several_faces", "More than one face. Only you should be in the picture.", i)
            if faces[0].score < ENROLL_MIN_SCORE:
                raise FaceInputError("unclear_face", "The face is not clear enough.", i)
            embeddings.append(np.array(faces[0].embedding, np.float32))
        for i in range(1, len(embeddings)):
            if cosine_distance(embeddings[0], embeddings[i]) > ENROLL_MAX_SPREAD:
                raise FaceInputError("different_person", "This photo does not look like the same person as photo 1.", i)
        mean = np.mean(embeddings, axis=0)
        mean /= np.linalg.norm(mean) + 1e-12
        return [round(float(v), 6) for v in mean], len(embeddings)
