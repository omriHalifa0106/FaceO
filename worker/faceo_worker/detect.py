"""Face detection with YuNet (OpenCV FaceDetectorYN), multi-scale + orientation check.

YuNet finds faces from roughly 10 px to 300 px (per its README), so one pass is
not enough for both a selfie and a distant group: we run a small pass (big
faces) and a large pass (small faces), then merge.

Every box and landmark returned is in the coordinates of the upright image the
caller passed in, whatever rotation found it. Alignment (embed.py) works from
the 5 landmarks, so a face found in a rotated copy is still cropped upright.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path

import cv2
import numpy as np

# Longest image side for each detection pass (capped at the image size).
PASS_SIDES = (640, 1920)
# Stage-0 bench: real faces scored >= 0.91; a coffee cup 0.73 and a roof 0.62.
MIN_SCORE = 0.8
NMS_THRESHOLD = 0.3
# Faces smaller than this (px, in the analysed image) give unreliable embeddings.
MIN_FACE_SIDE = 24
MAX_FACES = 100
# Orientation check: a quick pass at this size in all 4 rotations.
ORIENT_SIDE = 640
# Another rotation must beat the upright one by this much (sum of face scores).
ORIENT_MARGIN = 0.1

# cv2.rotate codes, and the angle (clockwise) each one turns the image by.
ROTATIONS = {
    90: cv2.ROTATE_90_CLOCKWISE,
    270: cv2.ROTATE_90_COUNTERCLOCKWISE,
    180: cv2.ROTATE_180,
}


@dataclass
class Face:
    # x, y, w, h in pixels of the analysed (upright) image
    box: np.ndarray
    # 5 x 2: right eye, left eye, nose tip, right mouth corner, left mouth corner
    # (subject's right/left, i.e. image-left eye first; same order as ArcFace's template)
    landmarks: np.ndarray
    score: float
    # Which rotation of the image found it (0 = as uploaded, after EXIF).
    rotation: int = 0
    extra: dict = field(default_factory=dict)


@dataclass
class DetectResult:
    faces: list[Face]
    # 0 when the upright pass found faces, else the rotation that worked (or 0 if none did)
    rotation: int
    passes: int


def _iou_smaller(a: np.ndarray, b: np.ndarray) -> float:
    """Intersection over the smaller box (a cut-off face inside a full one counts as the same face)."""
    ix = max(0.0, min(a[0] + a[2], b[0] + b[2]) - max(a[0], b[0]))
    iy = max(0.0, min(a[1] + a[3], b[1] + b[3]) - max(a[1], b[1]))
    smaller = min(a[2] * a[3], b[2] * b[3])
    return float(ix * iy / smaller) if smaller > 0 else 0.0


def merge_faces(faces: list[Face], overlap: float = 0.5) -> list[Face]:
    """Keep the most confident detection of each face."""
    kept: list[Face] = []
    for f in sorted(faces, key=lambda f: f.score, reverse=True):
        if all(_iou_smaller(f.box, k.box) <= overlap for k in kept):
            kept.append(f)
    return kept


def _unrotate_points(pts: np.ndarray, rotation: int, width: int, height: int) -> np.ndarray:
    """Map points from an image rotated clockwise by `rotation` back to the original (width x height)."""
    x, y = pts[:, 0], pts[:, 1]
    if rotation == 90:  # x' = H - y, y' = x
        return np.stack([y, height - x], axis=1)
    if rotation == 270:  # x' = y, y' = W - x
        return np.stack([width - y, x], axis=1)
    if rotation == 180:
        return np.stack([width - x, height - y], axis=1)
    return pts


class Detector:
    def __init__(self, model_path: Path | str, min_score: float = MIN_SCORE, min_face_side: int = MIN_FACE_SIDE):
        self.min_score = min_score
        self.min_face_side = min_face_side
        # A low internal threshold; filtering happens in detect() so callers can tune it.
        self._net = cv2.FaceDetectorYN.create(str(model_path), "", (320, 320), 0.3, NMS_THRESHOLD, 5000)

    def _run(self, bgr: np.ndarray) -> np.ndarray:
        h, w = bgr.shape[:2]
        self._net.setInputSize((w, h))
        _, out = self._net.detect(bgr)
        return out if out is not None else np.zeros((0, 15), np.float32)

    def _scan(self, bgr: np.ndarray) -> tuple[list[Face], int]:
        """Multi-scale detection on one orientation, in that orientation's pixel coordinates."""
        h, w = bgr.shape[:2]
        longest = max(h, w)
        sides = sorted({min(s, longest) for s in PASS_SIDES})
        found: list[Face] = []
        for side in sides:
            scale = side / longest
            img = bgr if scale == 1 else cv2.resize(bgr, (round(w * scale), round(h * scale)), interpolation=cv2.INTER_AREA)
            for row in self._run(img):
                box = row[0:4] / scale
                lms = row[4:14].reshape(5, 2) / scale
                found.append(Face(box=box.astype(np.float32), landmarks=lms.astype(np.float32), score=float(row[14])))
        faces = [f for f in merge_faces(found) if f.score >= self.min_score and min(f.box[2], f.box[3]) >= self.min_face_side]
        return faces[:MAX_FACES], len(sides)

    def _orientation(self, bgr: np.ndarray) -> tuple[int, int]:
        """Pick the rotation whose quick (ORIENT_SIDE) pass finds the most confident faces.

        A face seen sideways or upside down still produces detections, but with
        lower scores and misplaced landmarks (so useless embeddings): comparing
        orientations beats "rotate only when nothing was found".
        """
        h, w = bgr.shape[:2]
        scale = min(1.0, ORIENT_SIDE / max(h, w))
        small = bgr if scale == 1 else cv2.resize(bgr, (round(w * scale), round(h * scale)), interpolation=cv2.INTER_AREA)
        best_rotation, best_total = 0, 0.0
        for rotation in (0, *ROTATIONS):
            img = small if rotation == 0 else cv2.rotate(small, ROTATIONS[rotation])
            total = float(sum(r[14] for r in self._run(img) if r[14] >= self.min_score))
            if total > best_total + ORIENT_MARGIN:  # ties keep the upright photo
                best_rotation, best_total = rotation, total
        return best_rotation, 1 + len(ROTATIONS)

    def detect(self, bgr: np.ndarray, try_rotations: bool = True) -> DetectResult:
        rotation, passes = self._orientation(bgr) if try_rotations else (0, 0)
        if rotation == 0:
            faces, n = self._scan(bgr)
            return DetectResult(faces, 0, passes + n)

        h, w = bgr.shape[:2]
        faces, n = self._scan(cv2.rotate(bgr, ROTATIONS[rotation]))
        for f in faces:
            corners = np.array([[f.box[0], f.box[1]], [f.box[0] + f.box[2], f.box[1] + f.box[3]]], np.float32)
            c = _unrotate_points(corners, rotation, w, h)
            x0, y0 = c.min(axis=0)
            x1, y1 = c.max(axis=0)
            f.box = np.array([x0, y0, x1 - x0, y1 - y0], np.float32)
            f.landmarks = _unrotate_points(f.landmarks, rotation, w, h).astype(np.float32)
            f.rotation = rotation
        return DetectResult(faces, rotation, passes + n)
