from dataclasses import replace

from fastapi.testclient import TestClient

from faceo_worker.api import RATE_LIMITS, Services, create_app
from faceo_worker.pipeline import FaceInputError, RegionFace
from faceo_worker.supabase_rpc import RpcError
from tests.test_jobs import SETTINGS

PHOTO_ID = "00000000-0000-0000-0000-000000000101"
AUTH = {"Authorization": "Bearer user-jwt"}


class FakeUsers:
    def __init__(self, member=True):
        self.member = member

    def user_id(self, token):
        return "u1" if token == "user-jwt" else None

    def photo(self, token, photo_id):
        return {"id": photo_id, "group_id": "g", "storage_key": "groups/g/p.jpg"} if self.member else None


class FakeAdmin:
    def __init__(self, consent=True):
        self.consent = consent

    def has_face_consent(self, uid):
        return self.consent


class FakePipeline:
    def __init__(self, enroll_error=None):
        self.enroll_error = enroll_error
        self.samples = None

    def describe_region(self, data, box):
        return RegionFace(box=box, score=0.7, embedding=[0.0] * 512, method="detected")

    def reference_embedding(self, samples):
        self.samples = list(samples)
        if self.enroll_error:
            raise self.enroll_error
        return [0.1] * 512, len(samples)


class FakeStorage:
    def get(self, key):
        return b"img"


class FakeRpc:
    def __init__(self, error=None):
        self.error = error
        self.calls = []

    def call(self, fn, **params):
        self.calls.append((fn, params))
        if self.error:
            raise self.error
        if fn == "worker_add_manual_face":
            return [{"tag_id": "t1", "user_id": None, "guest_id": "g1", "box": params["p_face"]["box"], "match_distance": None}]
        return None


def make(users=None, admin=None, pipeline=None, rpc=None):
    services = Services(pipeline or FakePipeline(), FakeStorage(), rpc or FakeRpc(), users or FakeUsers(), admin or FakeAdmin())
    app = create_app(replace(SETTINGS, allowed_origins=("https://faceo.app",)), trigger=lambda: None, services=lambda: services)
    return TestClient(app), services


BOX = {"x": 0.1, "y": 0.2, "w": 0.1, "h": 0.1}


# --- /manual-face -----------------------------------------------------------
def test_manual_face_adds_tag_as_the_user():
    client, s = make()
    res = client.post("/manual-face", json={"photo_id": PHOTO_ID, "box": BOX}, headers=AUTH)
    assert res.status_code == 200 and res.json()["tag"]["tag_id"] == "t1" and res.json()["method"] == "detected"
    fn, params = s.rpc.calls[0]
    assert fn == "worker_add_manual_face" and params["p_actor"] == "u1" and params["p_photo_id"] == PHOTO_ID


def test_manual_face_needs_a_valid_token():
    client, s = make()
    assert client.post("/manual-face", json={"photo_id": PHOTO_ID, "box": BOX}).status_code == 401
    assert client.post("/manual-face", json={"photo_id": PHOTO_ID, "box": BOX}, headers={"Authorization": "Bearer nope"}).status_code == 401
    assert s.rpc.calls == []


def test_manual_face_on_a_photo_outside_my_groups_is_not_found():
    client, s = make(users=FakeUsers(member=False))
    res = client.post("/manual-face", json={"photo_id": PHOTO_ID, "box": BOX}, headers=AUTH)
    assert res.status_code == 404 and s.rpc.calls == []


def test_manual_face_box_must_be_inside_the_photo():
    client, _ = make()
    res = client.post("/manual-face", json={"photo_id": PHOTO_ID, "box": {"x": 0.95, "y": 0.1, "w": 0.2, "h": 0.1}}, headers=AUTH)
    assert res.status_code == 400
    assert client.post("/manual-face", json={"photo_id": "x", "box": BOX}, headers=AUTH).status_code == 422


def test_manual_face_duplicate_maps_to_409():
    err = RpcError("worker_add_manual_face", 409, '{"code":"23505","message":"This face is already marked in the photo"}')
    client, _ = make(rpc=FakeRpc(error=err))
    res = client.post("/manual-face", json={"photo_id": PHOTO_ID, "box": BOX}, headers=AUTH)
    assert res.status_code == 409 and res.json()["error"]["message"] == "This face is already marked in the photo"


def test_unexpected_database_error_is_not_leaked():
    err = RpcError("worker_add_manual_face", 500, '{"code":"XX000","message":"internal detail"}')
    client, _ = make(rpc=FakeRpc(error=err))
    res = client.post("/manual-face", json={"photo_id": PHOTO_ID, "box": BOX}, headers=AUTH)
    assert res.status_code == 502 and "internal" not in res.text


def test_manual_face_rate_limit():
    client, _ = make()
    limit, _ = RATE_LIMITS["manual-face"]
    codes = [client.post("/manual-face", json={"photo_id": PHOTO_ID, "box": BOX}, headers=AUTH).status_code for _ in range(limit + 1)]
    assert codes[-1] == 429 and set(codes[:-1]) == {200}


# --- /enroll ------------------------------------------------------------------
def files(n):
    return [("photos", (f"s{i}.jpg", b"jpeg-bytes", "image/jpeg")) for i in range(n)]


def test_enroll_saves_reference_for_the_user():
    client, s = make()
    res = client.post("/enroll", files=files(3), headers=AUTH)
    assert res.status_code == 200 and res.json() == {"sample_count": 3, "linked_photos": 0}
    fn, params = s.rpc.calls[0]
    assert fn == "worker_set_face_reference" and params["p_user_id"] == "u1" and len(params["p_embedding"]) == 512


def test_enroll_requires_consent_before_any_processing():
    pipeline = FakePipeline()
    client, s = make(admin=FakeAdmin(consent=False), pipeline=pipeline)
    res = client.post("/enroll", files=files(1), headers=AUTH)
    assert res.status_code == 403 and pipeline.samples is None and s.rpc.calls == []


def test_enroll_reports_which_selfie_failed():
    client, s = make(pipeline=FakePipeline(enroll_error=FaceInputError("several_faces", "More than one face.", 1)))
    res = client.post("/enroll", files=files(2), headers=AUTH)
    assert res.status_code == 422 and res.json()["error"] == {"code": "several_faces", "message": "More than one face.", "index": 1}
    assert s.rpc.calls == []


def test_enroll_rejects_huge_files():
    client, _ = make()
    big = [("photos", ("big.jpg", b"x" * (10 * 1024 * 1024 + 1), "image/jpeg"))]
    assert client.post("/enroll", files=big, headers=AUTH).status_code == 413


# --- CORS -----------------------------------------------------------------------
def test_cors_allows_app_and_configured_origins_only():
    client, _ = make()
    pre = {"Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization"}
    ok = client.options("/manual-face", headers={"Origin": "https://faceo.app", **pre})
    app = client.options("/manual-face", headers={"Origin": "https://localhost", **pre})
    bad = client.options("/manual-face", headers={"Origin": "https://evil.example", **pre})
    assert ok.headers.get("access-control-allow-origin") == "https://faceo.app"
    assert app.headers.get("access-control-allow-origin") == "https://localhost"
    assert "access-control-allow-origin" not in bad.headers
