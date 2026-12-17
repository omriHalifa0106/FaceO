from dataclasses import replace

import pytest

from faceo_worker.config import Settings
from faceo_worker.jobs import Worker
from faceo_worker.pipeline import Analysis

SETTINGS = Settings(
    supabase_url="https://x.supabase.co", service_key="k", anon_key="a", r2_account_id=None, r2_access_key_id=None,
    r2_secret_access_key=None, r2_bucket=None, r2_public_url=None, webhook_secret="s", dry_run=False,
    batch_size=2, max_photos_per_run=10,
)


class FakeFace:
    box = {"x": 0.1, "y": 0.1, "w": 0.1, "h": 0.1}
    score = 0.9
    embedding = [0.0] * 512


class FakePipeline:
    def __init__(self, fail_on=()):
        self.fail_on = set(fail_on)
        self.calls = []

    def analyze(self, data, thumbnail=True):
        self.calls.append((data, thumbnail))
        if data in self.fail_on:
            raise ValueError("cannot read image")
        return Analysis(width=40, height=30, faces=[FakeFace()], rotation=90, thumbnail=b"thumb" if thumbnail else None)


class FakeStorage:
    def __init__(self, fail_put=False):
        self.fail_put = fail_put
        self.puts = []

    def get(self, key):
        return key.encode()

    def put_thumbnail(self, key, data):
        if self.fail_put:
            raise OSError("R2 down")
        self.puts.append(key)


class FakeRpc:
    def __init__(self, queue=()):
        self.queue = list(queue)
        self.calls = []

    def call(self, fn, **params):
        self.calls.append((fn, params))
        if fn == "worker_claim_photos":
            batch, self.queue = self.queue[: params["p_limit"]], self.queue[params["p_limit"]:]
            return batch
        if fn == "worker_ingest_photo_v2":
            return [{"tag_id": "t"}]
        return None


def photo(i, thumb=None):
    return {"id": f"p{i}", "storage_key": f"groups/g/p{i}.jpg", "thumb_key": thumb, "attempt": 1}


def test_process_uploads_thumbnail_then_ingests():
    rpc, storage = FakeRpc(), FakeStorage()
    res = Worker(SETTINGS, storage, rpc, FakePipeline()).process(photo(1))
    assert res.ok and res.faces == 1 and res.rotation == 90 and res.thumbnail == "created"
    assert storage.puts == ["groups/g/p1.thumb.jpg"]
    fn, params = rpc.calls[-1]
    assert fn == "worker_ingest_photo_v2"
    assert params["p_thumbnail"] is True and params["p_width"] == 40 and len(params["p_faces"][0]["embedding"]) == 512


def test_existing_thumbnail_is_not_rendered_again():
    pipeline, storage = FakePipeline(), FakeStorage()
    Worker(SETTINGS, storage, FakeRpc(), pipeline).process(photo(1, thumb="groups/g/p1.thumb.jpg"))
    assert pipeline.calls[0][1] is False and storage.puts == []


def test_thumbnail_failure_still_stores_faces():
    rpc = FakeRpc()
    res = Worker(SETTINGS, FakeStorage(fail_put=True), rpc, FakePipeline()).process(photo(1))
    assert res.ok and res.thumbnail == "failed"
    assert rpc.calls[-1][1]["p_thumbnail"] is False


def test_analysis_error_marks_photo_failed():
    rpc = FakeRpc()
    res = Worker(SETTINGS, FakeStorage(), rpc, FakePipeline(fail_on={b"groups/g/p1.jpg"})).process(photo(1))
    assert not res.ok and "cannot read image" in res.error
    assert rpc.calls == [("worker_fail_photo", {"p_photo_id": "p1", "p_error": res.error})]


def test_dry_run_writes_nothing():
    rpc, storage = FakeRpc(), FakeStorage()
    res = Worker(replace(SETTINGS, dry_run=True), storage, rpc, FakePipeline()).process(photo(1))
    assert res.ok and rpc.calls == [] and storage.puts == []


def test_run_queue_drains_and_rechecks_before_stopping():
    rpc = FakeRpc(queue=[photo(i) for i in range(5)])
    sleeps = []
    results = Worker(SETTINGS, FakeStorage(), rpc, FakePipeline()).run_queue(sleep=sleeps.append)
    assert [r.photo_id for r in results] == [f"p{i}" for i in range(5)]
    assert len(sleeps) == 2  # two idle re-checks, then stop


def test_run_queue_respects_per_run_cap():
    rpc = FakeRpc(queue=[photo(i) for i in range(30)])
    results = Worker(replace(SETTINGS, max_photos_per_run=3), FakeStorage(), rpc, FakePipeline()).run_queue(sleep=lambda s: None)
    assert len(results) == 3


def test_run_queue_refused_in_dry_run():
    with pytest.raises(RuntimeError):
        Worker(replace(SETTINGS, dry_run=True), FakeStorage(), FakeRpc(), FakePipeline()).run_queue()


class QualityPipeline(FakePipeline):
    def analyze(self, data, thumbnail=True):
        return replace(super().analyze(data, thumbnail), phash=-42, quality=0.7)


def test_quality_is_stored_after_ingest():
    rpc = FakeRpc()
    res = Worker(SETTINGS, FakeStorage(), rpc, QualityPipeline()).process(photo(1))
    assert res.ok
    assert [c[0] for c in rpc.calls] == ["worker_ingest_photo_v2", "worker_set_photo_quality"]
    assert rpc.calls[-1][1] == {"p_photo_id": "p1", "p_phash": -42, "p_quality": 0.7}


def test_quality_failure_does_not_fail_the_photo():
    class BrokenQualityRpc(FakeRpc):
        def call(self, fn, **params):
            if fn == "worker_set_photo_quality":
                raise RuntimeError("function does not exist")
            return super().call(fn, **params)

    rpc = BrokenQualityRpc()
    res = Worker(SETTINGS, FakeStorage(), rpc, QualityPipeline()).process(photo(1))
    assert res.ok and not res.error
    assert [c[0] for c in rpc.calls] == ["worker_ingest_photo_v2"]


def test_no_quality_rpc_without_hash():
    rpc = FakeRpc()
    Worker(SETTINGS, FakeStorage(), rpc, FakePipeline()).process(photo(1))
    assert "worker_set_photo_quality" not in [c[0] for c in rpc.calls]
