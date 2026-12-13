"""HTTP surface of the worker (FastAPI). Same app locally (uvicorn) and on Modal.

POST /process   wake-up call from the database (pg_net trigger / pg_cron sweep).
                Header X-Worker-Secret must equal WORKER_WEBHOOK_SECRET. The body
                is ignored: the worker claims whatever is pending.
GET  /health
"""

from __future__ import annotations

import hmac
import logging
import time
from typing import Callable

from fastapi import FastAPI, Header, HTTPException

from .config import Settings

log = logging.getLogger("faceo.api")

# Several uploads arrive within seconds; one queue run handles them all.
TRIGGER_DEBOUNCE_SECONDS = 10.0


def create_app(settings: Settings, trigger: Callable[[], None], clock: Callable[[], float] = time.monotonic) -> FastAPI:
    """`trigger` starts a queue run without waiting (Modal: run_queue.spawn)."""
    app = FastAPI(title="FaceO face worker", docs_url=None, redoc_url=None, openapi_url=None)
    state = {"last_trigger": float("-inf")}

    @app.get("/health")
    def health() -> dict:
        return {"ok": True}

    @app.post("/process", status_code=202)
    def process(x_worker_secret: str | None = Header(default=None)) -> dict:
        expected = settings.webhook_secret
        if not expected or not x_worker_secret or not hmac.compare_digest(x_worker_secret, expected):
            raise HTTPException(status_code=401, detail="unauthorized")
        now = clock()
        if now - state["last_trigger"] < TRIGGER_DEBOUNCE_SECONDS:
            return {"started": False, "reason": "a run was started moments ago"}
        state["last_trigger"] = now
        trigger()
        return {"started": True}

    return app
