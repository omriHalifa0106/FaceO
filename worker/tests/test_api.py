from dataclasses import replace

from fastapi.testclient import TestClient

from faceo_worker.api import TRIGGER_DEBOUNCE_SECONDS, create_app
from tests.test_jobs import SETTINGS


def make(secret="s3cret"):
    now = {"t": 0.0}
    triggered = []
    app = create_app(replace(SETTINGS, webhook_secret=secret), trigger=lambda: triggered.append(1), clock=lambda: now["t"])
    return TestClient(app), triggered, now


def test_process_requires_secret():
    client, triggered, _ = make()
    assert client.post("/process").status_code == 401
    assert client.post("/process", headers={"X-Worker-Secret": "wrong"}).status_code == 401
    assert triggered == []


def test_process_triggers_and_debounces():
    client, triggered, now = make()
    h = {"X-Worker-Secret": "s3cret"}
    assert client.post("/process", headers=h).json() == {"started": True}
    assert client.post("/process", headers=h).json()["started"] is False
    now["t"] += TRIGGER_DEBOUNCE_SECONDS + 1
    assert client.post("/process", headers=h).json() == {"started": True}
    assert len(triggered) == 2


def test_no_secret_configured_refuses_everything():
    client, triggered, _ = make(secret=None)
    assert client.post("/process", headers={"X-Worker-Secret": ""}).status_code == 401
    assert triggered == []


def test_health():
    client, _, _ = make()
    assert client.get("/health").json() == {"ok": True}
