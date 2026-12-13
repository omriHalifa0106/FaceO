import cv2
import numpy as np
import pytest

from faceo_worker.detect import ROTATIONS, Face, _unrotate_points, merge_faces
from faceo_worker.embed import ARCFACE_TEMPLATE, ALIGNED_SIZE, _umeyama, align_face
from faceo_worker.storage import thumb_key_for


@pytest.mark.parametrize("rotation", list(ROTATIONS))
def test_unrotate_points_matches_cv2_rotate(rotation):
    h, w = 30, 50
    img = np.zeros((h, w), np.uint8)
    x, y = 7, 11
    img[y, x] = 255
    rotated = cv2.rotate(img, ROTATIONS[rotation])
    ry, rx = np.argwhere(rotated == 255)[0]
    back = _unrotate_points(np.array([[rx + 0.5, ry + 0.5]], np.float32), rotation, w, h)[0]
    # pixel centres map back to the same pixel
    assert (int(back[0]), int(back[1])) == (x, y)


def test_merge_keeps_most_confident_per_face():
    def face(x, score):
        return Face(box=np.array([x, 0, 10, 10], np.float32), landmarks=np.zeros((5, 2), np.float32), score=score)

    kept = merge_faces([face(0, 0.8), face(1, 0.9), face(50, 0.7)])
    assert sorted(f.score for f in kept) == [0.7, 0.9]


def test_umeyama_recovers_similarity_transform():
    angle, scale, shift = np.deg2rad(30), 1.7, np.array([5.0, -3.0])
    rot = scale * np.array([[np.cos(angle), -np.sin(angle)], [np.sin(angle), np.cos(angle)]])
    src = ARCFACE_TEMPLATE.astype(np.float64)
    dst = src @ rot.T + shift
    m = _umeyama(src, dst)
    assert np.allclose(m[:, :2], rot, atol=1e-4) and np.allclose(m[:, 2], shift, atol=1e-3)


def test_align_face_output_shape():
    img = np.random.default_rng(0).integers(0, 255, (200, 200, 3), dtype=np.uint8)
    crop = align_face(img, ARCFACE_TEMPLATE + 40)
    assert crop.shape == (ALIGNED_SIZE, ALIGNED_SIZE, 3)


def test_thumb_key_matches_sql():
    assert thumb_key_for("groups/g/abc.jpeg") == "groups/g/abc.thumb.jpg"
    assert thumb_key_for("groups/g/abc.webp") == "groups/g/abc.thumb.jpg"
