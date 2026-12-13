"""End-to-end pipeline checks on real photos (skipped unless FACEO_TEST_IMAGES points to a folder).

Photos of people are private: they are never committed, only read from that folder.
"""

import io
import os
from pathlib import Path

import numpy as np
import pytest
from PIL import Image

from faceo_worker.embed import cosine_distance
from faceo_worker.pipeline import Pipeline, load_image

FOLDER = os.environ.get("FACEO_TEST_IMAGES")
pytestmark = pytest.mark.skipif(not FOLDER, reason="set FACEO_TEST_IMAGES to a folder of photos")


@pytest.fixture(scope="module")
def pipeline():
    return Pipeline()


@pytest.fixture(scope="module")
def photo_with_faces(pipeline):
    for path in sorted(Path(FOLDER).iterdir()):
        if path.suffix.lower() in {".jpg", ".jpeg", ".png", ".webp"}:
            data = path.read_bytes()
            res = pipeline.analyze(data, thumbnail=False)
            if res.faces:
                return data, res
    pytest.skip("no photo with a face in FACEO_TEST_IMAGES")


@pytest.mark.parametrize("angle", [90, 180, 270])
def test_rotated_photo_gives_same_faces(pipeline, photo_with_faces, angle):
    data, upright = photo_with_faces
    buf = io.BytesIO()
    load_image(data).rotate(-angle, expand=True).save(buf, "JPEG", quality=92)
    res = pipeline.analyze(buf.getvalue(), thumbnail=False)
    assert len(res.faces) == len(upright.faces)
    for f in upright.faces:
        e = np.array(f.embedding, np.float32)
        assert min(cosine_distance(e, np.array(r.embedding, np.float32)) for r in res.faces) < 0.15


def test_embeddings_are_unit_length(photo_with_faces):
    _, res = photo_with_faces
    for f in res.faces:
        assert len(f.embedding) == 512
        assert abs(np.linalg.norm(f.embedding) - 1) < 1e-3


def test_thumbnail_is_small_jpeg(pipeline, photo_with_faces):
    data, _ = photo_with_faces
    thumb = pipeline.analyze(data, thumbnail=True).thumbnail
    img = Image.open(io.BytesIO(thumb))
    assert img.format == "JPEG" and max(img.size) <= 480


# --- hand-marked faces and enrollment ------------------------------------------
def _jitter(box, dx=0.15, grow=1.3):
    """A sloppier box than the detector's: shifted and bigger, still around the face."""
    w, h = box["w"] * grow, box["h"] * grow
    x = max(0.0, box["x"] - (w - box["w"]) / 2 + box["w"] * dx)
    y = max(0.0, box["y"] - (h - box["h"]) / 2)
    return {"x": x, "y": y, "w": min(w, 1 - x), "h": min(h, 1 - y)}


def test_marked_face_is_found_and_matches_the_detected_one(pipeline, photo_with_faces):
    data, res = photo_with_faces
    for f in res.faces:
        marked = pipeline.describe_region(data, _jitter(f.box))
        assert marked.method == "detected"
        assert cosine_distance(np.array(f.embedding, np.float32), np.array(marked.embedding, np.float32)) < 0.15


def test_box_fallback_still_resembles_the_person(pipeline, photo_with_faces):
    """No detector hit (forced): the drawn box alone gives a weaker but related embedding."""
    data, res = photo_with_faces
    f = res.faces[0]
    real = pipeline.detector.detect_in_region
    pipeline.detector.detect_in_region = lambda *a, **k: None
    try:
        marked = pipeline.describe_region(data, f.box)
    finally:
        pipeline.detector.detect_in_region = real
    d = cosine_distance(np.array(f.embedding, np.float32), np.array(marked.embedding, np.float32))
    print(f"box-fallback distance to detected embedding: {d:.3f}")
    assert marked.method == "box" and d < 0.6


def test_enrollment_from_a_single_face_photo(pipeline):
    for path in sorted(Path(FOLDER).iterdir()):
        if path.suffix.lower() not in {".jpg", ".jpeg", ".png", ".webp"}:
            continue
        data = path.read_bytes()
        faces = pipeline.analyze(data, thumbnail=False).faces
        if len(faces) == 1:
            emb, n = pipeline.reference_embedding([data, data])
            assert n == 2 and abs(np.linalg.norm(emb) - 1) < 1e-3
            return
    pytest.skip("no single-face photo")


def test_enrollment_rejects_group_photos(pipeline):
    from faceo_worker.pipeline import FaceInputError

    for path in sorted(Path(FOLDER).iterdir()):
        if path.suffix.lower() not in {".jpg", ".jpeg", ".png", ".webp"}:
            continue
        data = path.read_bytes()
        if len(pipeline.analyze(data, thumbnail=False).faces) > 1:
            with pytest.raises(FaceInputError) as err:
                pipeline.reference_embedding([data])
            assert err.value.code == "several_faces" and err.value.index == 0
            return
    pytest.skip("no group photo")


# --- re-embedding on a real photo -----------------------------------------------
@pytest.fixture(scope="module")
def group_photo(pipeline):
    for path in sorted(Path(FOLDER).iterdir()):
        if path.suffix.lower() in {".jpg", ".jpeg", ".png", ".webp"}:
            data = path.read_bytes()
            res = pipeline.analyze(data, thumbnail=False)
            if len(res.faces) >= 3:
                return data, res
    pytest.skip("no photo with 3+ faces in FACEO_TEST_IMAGES")


def test_reembed_plan_on_real_photo(pipeline, group_photo):
    """Old tags = the faces with browser-style (bigger, shifted) boxes, minus one face,
    plus a false positive on the background and a protected box on the background."""
    from faceo_worker.jobs import Worker
    from faceo_worker.reembed import Reembedder
    from tests.test_jobs import SETTINGS, FakeStorage

    data, res = group_photo
    faces = res.faces
    tags = [{"id": f"t{i}", "box": _jitter(f.box, dx=0.1, grow=1.5), "protected": False} for i, f in enumerate(faces[1:])]
    tags.append({"id": "bogus", "box": {"x": 0.0, "y": 0.9, "w": 0.08, "h": 0.08}, "protected": False})
    tags.append({"id": "named", "box": {"x": 0.9, "y": 0.9, "w": 0.08, "h": 0.08}, "protected": True})
    from dataclasses import replace

    worker = Worker(replace(SETTINGS, dry_run=True), FakeStorage(), None, pipeline)
    params, out, _, _ = Reembedder(worker).plan({"id": "p", "storage_key": "k", "thumb_key": "t", "tags": tags}, data)
    print(f"\nreembed plan: matched={out.matched} recovered={out.recovered} kept_box={out.kept_box} deleted={out.deleted} extras={out.extras}")
    assert out.matched == len(faces) - 1
    assert out.extras == 1  # the face without a tag
    assert params["p_delete"] == ["bogus"]
    assert {t["id"] for t in params["p_tags"]} == {f"t{i}" for i in range(len(faces) - 1)} | {"named"}
    # matched tags carry the same embedding as a fresh detection of that face
    for t in params["p_tags"]:
        if t["id"].startswith("t"):
            i = int(t["id"][1:]) + 1
            assert cosine_distance(np.array(faces[i].embedding, np.float32), np.array(t["embedding"], np.float32)) < 0.05
