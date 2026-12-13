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
