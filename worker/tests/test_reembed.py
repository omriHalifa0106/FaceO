from dataclasses import replace

import pytest

from faceo_worker.jobs import Worker
from faceo_worker.pipeline import Analysis, AnalyzedFace, RegionFace
from faceo_worker.reembed import Reembedder, box_iou, match_tags_to_faces, same_face
from tests.test_jobs import SETTINGS, FakeStorage


def box(x, y, w=0.1, h=0.1):
    return {"x": x, "y": y, "w": w, "h": h}


def face(b, tag="f"):
    return AnalyzedFace(box=b, score=0.9, embedding=[0.0] * 512, rotation=0, face=None)  # type: ignore[arg-type]


def test_box_iou():
    assert box_iou(box(0, 0), box(0, 0)) == pytest.approx(1)
    assert box_iou(box(0, 0), box(0.5, 0.5)) == 0
    assert box_iou(box(0, 0, 0.2, 0.2), box(0.1, 0.1, 0.2, 0.2)) == pytest.approx(0.01 / 0.07)


def test_old_bigger_box_around_new_face_counts_as_same_face():
    old = box(0.10, 0.10, 0.20, 0.25)  # face-api style: larger, includes chin/forehead
    new = box(0.14, 0.15, 0.10, 0.12)
    assert box_iou(old, new) < 0.25 and same_face(old, new)


def test_matching_is_one_to_one_and_prefers_best_overlap():
    tags = [{"id": "a", "box": box(0.1, 0.1)}, {"id": "b", "box": box(0.12, 0.1)}]
    faces = [face(box(0.11, 0.1)), face(box(0.6, 0.6))]
    mapping, unmatched = match_tags_to_faces(tags, faces)
    assert len(mapping) == 1 and list(mapping.values()) == [0] and unmatched == [1]


class FakePipeline:
    """faces: detected in the photo; region: what a search inside a tag's box finds."""

    def __init__(self, faces, region=None):
        self.faces = faces
        self.region = region or {}

    def analyze(self, data, thumbnail=True):
        return Analysis(width=100, height=80, faces=self.faces, rotation=0, thumbnail=b"t" if thumbnail else None)

    def describe_region(self, data, b):
        """region: {(x, y) of a tag box: face box found inside it}; otherwise nothing found."""
        found = self.region.get((round(b["x"], 3), round(b["y"], 3)))
        if found is not None:
            return RegionFace(box=found, score=0.6, embedding=[1.0] + [0.0] * 511, method="detected")
        return RegionFace(box=b, score=None, embedding=[1.0] + [0.0] * 511, method="box")


class FakeRpc:
    def __init__(self, rows=()):
        self.rows = list(rows)
        self.calls = []

    def call(self, fn, **params):
        self.calls.append((fn, params))
        if fn == "worker_reembed_claim":
            if params.get("p_preview"):
                return self.rows[: params["p_limit"]]
            batch, self.rows = self.rows[: params["p_limit"]], self.rows[params["p_limit"]:]
            return batch
        if fn == "worker_reembed_photo":
            return {"updated": len(params["p_tags"]), "missing": 0}
        return None


def photo(tags, thumb="groups/g/p.thumb.jpg"):
    return {"id": "p1", "group_id": "g", "storage_key": "groups/g/p.jpg", "thumb_key": thumb, "tags": tags}


def test_plan_covers_every_tag_outcome():
    tags = [
        {"id": "matched", "box": box(0.10, 0.10), "protected": False},
        {"id": "recovered", "box": box(0.40, 0.40), "protected": False},
        {"id": "kept", "box": box(0.70, 0.10), "protected": True},
        {"id": "false-positive", "box": box(0.70, 0.70), "protected": False},
    ]
    faces = [face(box(0.11, 0.10)), face(box(0.20, 0.60))]  # second: a face the old model missed
    pipe = FakePipeline(faces, region={(0.4, 0.4): box(0.45, 0.45)})
    worker = Worker(SETTINGS, FakeStorage(), FakeRpc(), pipe)  # type: ignore[arg-type]
    params, res, _, _ = Reembedder(worker).plan(photo(tags), b"img")

    assert (res.matched, res.recovered, res.kept_box, res.deleted, res.extras) == (1, 1, 1, 1, 1)
    sent = {t["id"]: t for t in params["p_tags"]}
    assert set(sent) == {"matched", "recovered", "kept"}
    assert sent["kept"]["box"] == tags[2]["box"] and sent["kept"]["score"] is None
    assert params["p_delete"] == ["false-positive"]
    assert params["p_extras"][0]["box"] == box(0.20, 0.60)


def test_recovered_face_is_not_also_parked_as_extra():
    tags = [{"id": "t", "box": box(0.40, 0.40, 0.3, 0.3), "protected": False}]
    # the full scan saw this face, but too small vs the old box to match it;
    # the region search inside the old box then finds the same face
    faces = [face(box(0.42, 0.42, 0.06, 0.06))]
    pipe = FakePipeline(faces, region={(0.4, 0.4): box(0.415, 0.415, 0.07, 0.07)})
    params, res, _, _ = Reembedder(Worker(SETTINGS, FakeStorage(), FakeRpc(), pipe)).plan(photo(tags), b"img")  # type: ignore[arg-type]
    assert res.recovered == 1 and params["p_extras"] == []


def test_run_writes_each_photo_and_uploads_missing_thumbnail():
    rpc, storage = FakeRpc(rows=[photo([], thumb=None)]), FakeStorage()
    results = Reembedder(Worker(SETTINGS, storage, rpc, FakePipeline([face(box(0.1, 0.1))]))).run()  # type: ignore[arg-type]
    assert results[0].ok and storage.puts == ["groups/g/p.thumb.jpg"]
    fn, params = rpc.calls[1]
    assert fn == "worker_reembed_photo" and params["p_thumbnail"] is True and len(params["p_extras"]) == 1


def test_failure_releases_the_photo():
    class Broken(FakePipeline):
        def analyze(self, data, thumbnail=True):
            raise ValueError("bad image")

    rpc = FakeRpc(rows=[photo([])])
    results = Reembedder(Worker(SETTINGS, FakeStorage(), rpc, Broken([]))).run()  # type: ignore[arg-type]
    assert not results[0].ok
    assert rpc.calls[1][0] == "worker_reembed_release"


def test_preview_writes_nothing():
    rpc, storage = FakeRpc(rows=[photo([], thumb=None)] * 3), FakeStorage()
    worker = Worker(replace(SETTINGS, dry_run=True), storage, rpc, FakePipeline([face(box(0.1, 0.1))]))  # type: ignore[arg-type]
    results = Reembedder(worker).run(limit=2, preview=True)
    assert len(results) == 2 and storage.puts == []
    assert [c[0] for c in rpc.calls] == ["worker_reembed_claim"] and rpc.calls[0][1]["p_preview"] is True


def test_preview_and_dry_run_must_agree():
    with pytest.raises(RuntimeError):
        Reembedder(Worker(SETTINGS, FakeStorage(), FakeRpc(), FakePipeline([]))).run(preview=True)  # type: ignore[arg-type]
