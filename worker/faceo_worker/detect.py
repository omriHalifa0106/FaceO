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
# Hand-marked region: looser score (a person says there is a face here), the
# face scaled to about this size for YuNet, and context around the box.
REGION_MIN_SCORE = 0.5
REGION_FACE_PX = 160
REGION_PADDING = 0.6
# Orientation check: a quick pass at this size in all 4 rotations.
ORIENT_SIDE = 640
# Another rotation must beat the upright one by this much (sum of face scores).
ORIENT_MARGIN = 0.1
# A face found only in another rotation than the photo's: stricter than
# MIN_SCORE, since rotated copies give the odd false hit.
TURNED_MIN_SCORE = 0.85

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


def add_turned_faces(faces: list[Face], others: list[Face], min_face_side: int) -> list[Face]:
    """Add faces that only another rotation found confidently.

    One photo can hold faces turned different ways (a circle selfie, someone
    lying down): the photo's main rotation misses those. Faces already found
    keep priority (full-resolution pass); a newcomer needs TURNED_MIN_SCORE
    and must not overlap any kept face.
    """
    kept = list(faces)
    for f in sorted(others, key=lambda f: f.score, reverse=True):
        if len(kept) >= MAX_FACES:
            break
        if f.score < TURNED_MIN_SCORE or min(f.box[2], f.box[3]) < min_face_side:
            continue
        if all(_iou_smaller(f.box, k.box) <= 0.5 for k in kept):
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

    def _orientation(self, bgr: np.ndarray) -> tuple[int, int, dict[int, list[Face]]]:
        """Pick the rotation whose quick (ORIENT_SIDE) pass finds the most confident faces.

        A face seen sideways or upside down still produces detections, but with
        lower scores and misplaced landmarks (so useless embeddings): comparing
        orientations beats "rotate only when nothing was found".

        Also returns each rotation's confident faces, in `bgr` pixel
        coordinates, so faces turned differently from the rest can be added.
        """
        h, w = bgr.shape[:2]
        scale = min(1.0, ORIENT_SIDE / max(h, w))
        small = bgr if scale == 1 else cv2.resize(bgr, (round(w * scale), round(h * scale)), interpolation=cv2.INTER_AREA)
        sh, sw = small.shape[:2]
        best_rotation, best_total = 0, 0.0
        by_rotation: dict[int, list[Face]] = {}
        for rotation in (0, *ROTATIONS):
            img = small if rotation == 0 else cv2.rotate(small, ROTATIONS[rotation])
            rows = [r for r in self._run(img) if r[14] >= self.min_score]
            faces = []
            for r in rows:
                f = Face(box=r[0:4].astype(np.float32), landmarks=r[4:14].reshape(5, 2).astype(np.float32), score=float(r[14]))
                _unrotate_face(f, rotation, sw, sh)
                f.box, f.landmarks = (f.box / scale).astype(np.float32), (f.landmarks / scale).astype(np.float32)
                faces.append(f)
            by_rotation[rotation] = faces
            total = float(sum(r[14] for r in rows))
            if total > best_total + ORIENT_MARGIN:  # ties keep the upright photo
                best_rotation, best_total = rotation, total
        return best_rotation, 1 + len(ROTATIONS), by_rotation

    def detect(self, bgr: np.ndarray, try_rotations: bool = True) -> DetectResult:
        if not try_rotations:
            faces, n = self._scan(bgr)
            return DetectResult(faces, 0, n)

        rotation, passes, by_rotation = self._orientation(bgr)
        h, w = bgr.shape[:2]
        if rotation == 0:
            faces, n = self._scan(bgr)
        else:
            faces, n = self._scan(cv2.rotate(bgr, ROTATIONS[rotation]))
            for f in faces:
                _unrotate_face(f, rotation, w, h)
        others = [f for r, fs in by_rotation.items() if r != rotation for f in fs]
        return DetectResult(add_turned_faces(faces, others, self.min_face_side), rotation, passes + n)

    def detect_in_region(self, bgr: np.ndarray, box: np.ndarray, min_score: float = REGION_MIN_SCORE) -> Face | None:
        """Find the face a person boxed by hand (box: x, y, w, h in pixels of `bgr`).

        The region around the box is cut out and scaled so the face is about
        REGION_FACE_PX for YuNet, then tried in all 4 rotations (a hand-marked
        face is often one the full-photo scan missed: tilted, small, sideways).
        Returns the most confident face whose centre lies inside the box, in
        `bgr` pixel coordinates, or None.
        """
        x, y, bw, bh = (float(v) for v in box)
        h, w = bgr.shape[:2]
        pad = max(bw, bh) * REGION_PADDING
        x0, y0 = max(0, int(x - pad)), max(0, int(y - pad))
        x1, y1 = min(w, int(np.ceil(x + bw + pad))), min(h, int(np.ceil(y + bh + pad)))
        if x1 - x0 < 4 or y1 - y0 < 4:
            return None
        scale = float(np.clip(REGION_FACE_PX / max(bw, bh, 1.0), 0.25, 8.0))
        crop = cv2.resize(bgr[y0:y1, x0:x1], None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC if scale > 1 else cv2.INTER_AREA)
        ch, cw = crop.shape[:2]

        for rotation in (0, *ROTATIONS):
            img = crop if rotation == 0 else cv2.rotate(crop, ROTATIONS[rotation])
            best: Face | None = None
            for row in self._run(img):
                if row[14] < min_score:
                    continue
                f = Face(box=row[0:4].astype(np.float32), landmarks=row[4:14].reshape(5, 2).astype(np.float32), score=float(row[14]))
                _unrotate_face(f, rotation, cw, ch)
                # crop pixels -> image pixels
                f.box = np.array([f.box[0] / scale + x0, f.box[1] / scale + y0, f.box[2] / scale, f.box[3] / scale], np.float32)
                f.landmarks = (f.landmarks / scale + np.array([x0, y0], np.float32)).astype(np.float32)
                cx, cy = f.box[0] + f.box[2] / 2, f.box[1] + f.box[3] / 2
                if x <= cx <= x + bw and y <= cy <= y + bh and (best is None or f.score > best.score):
                    best = f
            if best is not None:
                return best
        return None


def _unrotate_face(f: Face, rotation: int, width: int, height: int) -> None:
    """Map a face found in a copy rotated by `rotation` back to the original (width x height)."""
    if rotation == 0:
        return
    corners = np.array([[f.box[0], f.box[1]], [f.box[0] + f.box[2], f.box[1] + f.box[3]]], np.float32)
    c = _unrotate_points(corners, rotation, width, height)
    x0, y0 = c.min(axis=0)
    x1, y1 = c.max(axis=0)
    f.box = np.array([x0, y0, x1 - x0, y1 - y0], np.float32)
    f.landmarks = _unrotate_points(f.landmarks, rotation, width, height).astype(np.float32)
    f.rotation = rotation
