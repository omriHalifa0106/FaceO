"""Queue processing: claim photos, analyse them, store faces + thumbnails.

Flow per photo (see migration 20261214000000_face_worker_v2.sql):
  worker_claim_photos   -> lease (attempt + 1)
  R2 get original       -> pipeline.analyze (faces, rotation, thumbnail)
  R2 put thumbnail      -> only if the photo has none; a failure here is not fatal
  worker_ingest_photo_v2 (faces, size, thumbnail uploaded?) -> tags, status 'done'
  worker_set_photo_quality (hash, quality) -> near-duplicate grouping; not fatal
On any error: worker_fail_photo (status 'failed'); the photo is claimed again
until face_worker_max_attempts().
"""

from __future__ import annotations

import logging
import time
from dataclasses import dataclass, field
from typing import Any

from .config import Settings
from .pipeline import Analysis, Pipeline
from .storage import PhotoStorage, PublicReadOnlyStorage, R2Storage, thumb_key_for
from .supabase_rpc import SupabaseRpc

log = logging.getLogger("faceo.worker")

# After the queue looks empty, check again this many times (photos uploaded
# one by one keep arriving for a few seconds after the wake-up call).
IDLE_RECHECKS = 2
IDLE_WAIT_SECONDS = 5.0


@dataclass
class JobResult:
    photo_id: str
    ok: bool
    faces: int = 0
    rotation: int = 0
    thumbnail: str = "skipped"  # created | skipped | failed
    seconds: float = 0.0
    error: str | None = None
    tags: list[dict] = field(default_factory=list)


def faces_payload(analysis: Analysis) -> list[dict[str, Any]]:
    return [{"box": f.box, "score": f.score, "embedding": f.embedding} for f in analysis.faces]


class Worker:
    def __init__(self, settings: Settings, storage: PhotoStorage, rpc: SupabaseRpc | None, pipeline: Pipeline | None = None):
        if not settings.dry_run and rpc is None:
            raise ValueError("A Supabase client is required unless FACEO_DRY_RUN is set")
        self.settings = settings
        self.storage = storage
        self.rpc = rpc
        self.pipeline = pipeline or Pipeline()

    @classmethod
    def from_settings(cls, settings: Settings, pipeline: Pipeline | None = None) -> "Worker":
        if settings.has_r2_credentials:
            storage: PhotoStorage = R2Storage(
                settings.r2_account_id, settings.r2_access_key_id, settings.r2_secret_access_key, settings.r2_bucket  # type: ignore[arg-type]
            )
        elif settings.r2_public_url and settings.dry_run:
            storage = PublicReadOnlyStorage(settings.r2_public_url)
        else:
            raise ValueError("R2 credentials are required (or R2_PUBLIC_URL with FACEO_DRY_RUN=1)")
        rpc = SupabaseRpc(settings.supabase_url, settings.service_key) if settings.supabase_url and settings.service_key else None
        return cls(settings, storage, rpc, pipeline)

    # -- one photo -------------------------------------------------------------
    def process(self, photo: dict[str, Any]) -> JobResult:
        """photo: a worker_claim_photos row (id, storage_key, thumb_key, ...)."""
        started = time.perf_counter()
        result = JobResult(photo_id=str(photo["id"]), ok=False)
        try:
            data = self.storage.get(photo["storage_key"])
            analysis = self.pipeline.analyze(data, thumbnail=not photo.get("thumb_key"))
            result.faces, result.rotation = len(analysis.faces), analysis.rotation

            thumbnail_uploaded = False
            if analysis.thumbnail and not self.settings.dry_run:
                try:
                    self.storage.put_thumbnail(thumb_key_for(photo["storage_key"]), analysis.thumbnail)
                    thumbnail_uploaded, result.thumbnail = True, "created"
                except Exception as err:  # the grid falls back to the original
                    result.thumbnail = "failed"
                    log.warning("thumbnail upload failed for %s: %s", result.photo_id, err)

            if not self.settings.dry_run:
                result.tags = self.rpc.call(  # type: ignore[union-attr]
                    "worker_ingest_photo_v2",
                    p_photo_id=result.photo_id,
                    p_faces=faces_payload(analysis),
                    p_width=analysis.width,
                    p_height=analysis.height,
                    p_thumbnail=thumbnail_uploaded,
                ) or []
                self._store_quality(result.photo_id, analysis)
            result.ok = True
        except Exception as err:
            result.error = f"{type(err).__name__}: {err}"[:500]
            log.exception("photo %s failed", result.photo_id)
            if not self.settings.dry_run and self.rpc is not None:
                try:
                    self.rpc.call("worker_fail_photo", p_photo_id=result.photo_id, p_error=result.error)
                except Exception:
                    log.exception("could not mark photo %s failed (lease will expire)", result.photo_id)
        result.seconds = round(time.perf_counter() - started, 3)
        return result

    def _store_quality(self, photo_id: str, analysis: Analysis) -> None:
        """Hash + quality for near-duplicates and "best first". The faces are already
        saved: a failure here (e.g. the migration is not applied yet) only logs."""
        if analysis.phash is None or analysis.quality is None:
            return
        try:
            self.rpc.call(  # type: ignore[union-attr]
                "worker_set_photo_quality", p_photo_id=photo_id, p_phash=analysis.phash, p_quality=analysis.quality
            )
        except Exception as err:
            log.warning("could not store quality for %s: %s", photo_id, err)

    # -- the queue ---------------------------------------------------------------
    def run_queue(self, sleep=time.sleep) -> list[JobResult]:
        """Claim and process photos until the queue stays empty (or the per-run cap)."""
        if self.settings.dry_run or self.rpc is None:
            raise RuntimeError("run_queue claims photos: not available in dry-run mode")
        results: list[JobResult] = []
        idle = 0
        while len(results) < self.settings.max_photos_per_run:
            limit = min(self.settings.batch_size, self.settings.max_photos_per_run - len(results))
            rows = self.rpc.call("worker_claim_photos", p_limit=limit, p_lease_seconds=self.settings.lease_seconds) or []
            if not rows:
                if idle >= IDLE_RECHECKS:
                    break
                idle += 1
                sleep(IDLE_WAIT_SECONDS)
                continue
            idle = 0
            for row in rows:
                res = self.process(row)
                results.append(res)
                log.info("photo %s: ok=%s faces=%d rot=%d %.2fs", res.photo_id, res.ok, res.faces, res.rotation, res.seconds)
        return results
