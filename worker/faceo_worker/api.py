"""HTTP surface of the worker (FastAPI). Same app locally (uvicorn) and on Modal.

POST /process       wake-up call from the database (pg_net trigger / pg_cron sweep).
                    Header X-Worker-Secret must equal WORKER_WEBHOOK_SECRET. The
                    body is ignored: the worker claims whatever is pending.
POST /enroll        multipart "photos" (1..5 selfies) + Authorization: Bearer <user JWT>.
                    Saves the user's 512-d face profile. Photos are never stored.
POST /manual-face   JSON {photo_id, box:{x,y,w,h}} + Authorization: Bearer <user JWT>.
                    Adds a face the user boxed by hand to a photo of their group.
GET  /health

Errors: {"error": {"code": "...", "message": "...", "index"?: n}} with an HTTP
status. Messages are English sentences the app translates (like the RPC ones).
"""

from __future__ import annotations

import hmac
import logging
import threading
import time
from collections import defaultdict, deque
from dataclasses import dataclass
from typing import Any, Callable

from fastapi import FastAPI, File, Header, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from .config import Settings
from .pipeline import FaceInputError, Pipeline
from .storage import PhotoStorage
from .supabase_rpc import RpcError, SupabaseAdmin, SupabaseRpc, SupabaseUserApi

log = logging.getLogger("faceo.api")

# Several uploads arrive within seconds; one queue run handles them all.
TRIGGER_DEBOUNCE_SECONDS = 10.0
MAX_SELFIE_BYTES = 10 * 1024 * 1024
# Per user, per container (Modal may run a few): a brake on abuse, not a quota.
RATE_LIMITS = {"enroll": (10, 600.0), "manual-face": (30, 60.0)}

# Capacitor app origins (Android / iOS WebView) are always allowed.
APP_ORIGINS = ("https://localhost", "capacitor://localhost", "http://localhost")

# RPC errors (Postgres SQLSTATE via PostgREST) -> HTTP status
SQLSTATE_STATUS = {"P0002": 404, "42501": 403, "23505": 409, "22023": 400}


@dataclass
class Services:
    pipeline: Pipeline
    storage: PhotoStorage
    rpc: SupabaseRpc
    users: SupabaseUserApi
    admin: SupabaseAdmin


class ApiError(Exception):
    def __init__(self, status: int, code: str, message: str, index: int | None = None):
        super().__init__(message)
        self.status, self.code, self.message, self.index = status, code, message, index


class BoxIn(BaseModel):
    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)
    w: float = Field(gt=0, le=1)
    h: float = Field(gt=0, le=1)


class ManualFaceIn(BaseModel):
    photo_id: str = Field(pattern=r"^[0-9a-fA-F-]{36}$")
    box: BoxIn


class RateLimiter:
    def __init__(self, clock: Callable[[], float]):
        self._clock = clock
        self._hits: dict[tuple[str, str], deque[float]] = defaultdict(deque)

    def check(self, action: str, user_id: str) -> None:
        limit, window = RATE_LIMITS[action]
        now = self._clock()
        hits = self._hits[(action, user_id)]
        while hits and now - hits[0] > window:
            hits.popleft()
        if len(hits) >= limit:
            raise ApiError(429, "rate_limited", "Too many requests. Try again in a few minutes.")
        hits.append(now)


def create_app(
    settings: Settings,
    trigger: Callable[[], None],
    services: Callable[[], Services] | None = None,
    clock: Callable[[], float] = time.monotonic,
) -> FastAPI:
    """`trigger` starts a queue run without waiting (Modal: run_queue.spawn).
    `services` is called lazily on the first user request (models load then)."""
    app = FastAPI(title="FaceO face worker", docs_url=None, redoc_url=None, openapi_url=None)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=list(dict.fromkeys((*settings.allowed_origins, *APP_ORIGINS))),
        allow_methods=["POST", "OPTIONS"],
        allow_headers=["authorization", "content-type"],
        max_age=3600,
    )
    state: dict[str, Any] = {"last_trigger": float("-inf"), "services": None}
    # One model run at a time per container: OpenCV's YuNet object is not thread-safe.
    model_lock = threading.Lock()
    init_lock = threading.Lock()
    limiter = RateLimiter(clock)

    def svc() -> Services:
        if services is None:
            raise ApiError(503, "not_configured", "The face service is not configured")
        with init_lock:  # concurrent first requests must not load the models twice
            if state["services"] is None:
                state["services"] = services()
        return state["services"]

    def current_user(authorization: str | None) -> tuple[str, str]:
        token = (authorization or "").removeprefix("Bearer ").strip()
        if not token or token == authorization:
            raise ApiError(401, "unauthorized", "You need to sign in first.")
        uid = svc().users.user_id(token)
        if not uid:
            raise ApiError(401, "unauthorized", "You need to sign in first.")
        return uid, token

    def rpc_error(err: RpcError) -> ApiError:
        status = SQLSTATE_STATUS.get(err.code or "", 502)
        if status == 502:
            log.error("rpc failed: %s", err)
            return ApiError(502, "database_error", "Something went wrong")
        return ApiError(status, err.code or "error", err.db_message or "Something went wrong")

    @app.exception_handler(ApiError)
    def on_api_error(_: Request, err: ApiError) -> JSONResponse:
        body: dict[str, Any] = {"code": err.code, "message": err.message}
        if err.index is not None:
            body["index"] = err.index
        return JSONResponse({"error": body}, status_code=err.status)

    @app.get("/health")
    def health() -> dict:
        return {"ok": True}

    @app.post("/process", status_code=202)
    def process(x_worker_secret: str | None = Header(default=None)) -> dict:
        expected = settings.webhook_secret
        if not expected or not x_worker_secret or not hmac.compare_digest(x_worker_secret, expected):
            raise ApiError(401, "unauthorized", "unauthorized")
        now = clock()
        if now - state["last_trigger"] < TRIGGER_DEBOUNCE_SECONDS:
            return {"started": False, "reason": "a run was started moments ago"}
        state["last_trigger"] = now
        trigger()
        return {"started": True}

    @app.post("/enroll")
    def enroll(photos: list[UploadFile] = File(...), authorization: str | None = Header(default=None)) -> dict:
        uid, _ = current_user(authorization)
        limiter.check("enroll", uid)
        s = svc()
        # Check consent BEFORE computing anything biometric.
        if not s.admin.has_face_consent(uid):
            raise ApiError(403, "no_consent", "Consent to biometric processing is required before saving a face profile")
        samples = []
        for i, upload in enumerate(photos):
            data = upload.file.read(MAX_SELFIE_BYTES + 1)
            if len(data) > MAX_SELFIE_BYTES:
                raise ApiError(413, "too_large", "Each photo must be under 10 MB", i)
            samples.append(data)
        try:
            with model_lock:
                embedding, count = s.pipeline.reference_embedding(samples)
        except FaceInputError as err:
            raise ApiError(422, err.code, str(err), err.index) from None
        finally:
            samples.clear()  # nothing biometric outlives the request
        try:
            linked = s.rpc.call("worker_set_face_reference", p_user_id=uid, p_embedding=embedding, p_sample_count=count)
        except RpcError as err:
            raise rpc_error(err) from None
        # The RPC links the member's guest faces and returns how many photos
        # (NULL before migration part B).
        return {"sample_count": count, "linked_photos": int(linked or 0)}

    @app.post("/manual-face")
    def manual_face(body: ManualFaceIn, authorization: str | None = Header(default=None)) -> dict:
        uid, token = current_user(authorization)
        limiter.check("manual-face", uid)
        b = body.box
        if b.x + b.w > 1.001 or b.y + b.h > 1.001:
            raise ApiError(400, "bad_box", "The marked area must be inside the photo")
        s = svc()
        # RLS: only members of the photo's group get the row back.
        photo = s.users.photo(token, body.photo_id)
        if not photo:
            raise ApiError(404, "not_found", "Photo not found")
        original = s.storage.get(photo["storage_key"])
        try:
            with model_lock:
                face = s.pipeline.describe_region(original, b.model_dump())
        except FaceInputError as err:
            raise ApiError(422, err.code, str(err)) from None
        try:
            rows = s.rpc.call(
                "worker_add_manual_face",
                p_actor=uid,
                p_photo_id=body.photo_id,
                p_face={"box": face.box, "score": face.score, "embedding": face.embedding},
            ) or []
        except RpcError as err:
            raise rpc_error(err) from None
        tag = rows[0] if rows else None
        return {"tag": tag, "method": face.method}

    return app


def services_from_settings(settings: Settings) -> Services:
    """Real services (models + Supabase + R2) for the user endpoints."""
    from .jobs import Worker

    if not (settings.supabase_url and settings.service_key and settings.anon_key):
        raise ApiError(503, "not_configured", "The face service is not configured")
    worker = Worker.from_settings(settings)
    return Services(
        pipeline=worker.pipeline,
        storage=worker.storage,
        rpc=worker.rpc,  # type: ignore[arg-type]
        users=SupabaseUserApi(settings.supabase_url, settings.anon_key),
        admin=SupabaseAdmin(settings.supabase_url, settings.service_key),
    )
