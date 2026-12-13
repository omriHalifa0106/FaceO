"""Re-embedding photos the browser model processed (see migration 20261215000000_face_reembed.sql).

For each photo: detect again with the server model, then decide per existing tag:
  matched     its box overlaps a newly detected face -> new embedding + box
  recovered   no overlap, but a face is found inside its box (region search,
              like a hand-marked face) -> that face's embedding + box
  kept-box    still nothing, but the tag is protected (manual, hand-marked,
              a member, a named guest) -> embedding of the box itself
  deleted     nothing there and nobody would miss it (automatic, unnamed
              guest/unknown): a false positive of the old model
New faces no tag claimed are "extras", matched in the finish phase.
"""

from __future__ import annotations

import logging
import time
from dataclasses import dataclass, field
from typing import Any

from .jobs import Worker
from .pipeline import AnalyzedFace, FaceInputError
from .storage import thumb_key_for

log = logging.getLogger("faceo.reembed")

# Old (face-api) and new (YuNet) boxes of one face differ in shape and size:
# a modest overlap, or each centre inside the other box, is the same face.
MIN_IOU = 0.25


def box_iou(a: dict, b: dict) -> float:
    ix = max(0.0, min(a["x"] + a["w"], b["x"] + b["w"]) - max(a["x"], b["x"]))
    iy = max(0.0, min(a["y"] + a["h"], b["y"] + b["h"]) - max(a["y"], b["y"]))
    inter = ix * iy
    union = a["w"] * a["h"] + b["w"] * b["h"] - inter
    return inter / union if union > 0 else 0.0


def _centre_inside(a: dict, b: dict) -> bool:
    cx, cy = a["x"] + a["w"] / 2, a["y"] + a["h"] / 2
    return b["x"] <= cx <= b["x"] + b["w"] and b["y"] <= cy <= b["y"] + b["h"]


def same_face(a: dict, b: dict) -> bool:
    return box_iou(a, b) >= MIN_IOU or (_centre_inside(a, b) and _centre_inside(b, a))


def match_tags_to_faces(tags: list[dict], faces: list[AnalyzedFace]) -> tuple[dict[str, int], list[int]]:
    """Greedy one-to-one matching by IoU. Returns ({tag_id: face index}, unmatched face indexes)."""
    pairs = sorted(
        ((box_iou(t["box"], f.box), ti, fi) for ti, t in enumerate(tags) for fi, f in enumerate(faces) if same_face(t["box"], f.box)),
        reverse=True,
    )
    used_tags: set[int] = set()
    used_faces: set[int] = set()
    mapping: dict[str, int] = {}
    for _, ti, fi in pairs:
        if ti in used_tags or fi in used_faces:
            continue
        used_tags.add(ti)
        used_faces.add(fi)
        mapping[str(tags[ti]["id"])] = fi
    return mapping, [i for i in range(len(faces)) if i not in used_faces]


@dataclass
class ReembedResult:
    photo_id: str
    ok: bool
    matched: int = 0
    recovered: int = 0
    kept_box: int = 0
    deleted: int = 0
    extras: int = 0
    seconds: float = 0.0
    error: str | None = None
    db: dict = field(default_factory=dict)


class Reembedder:
    def __init__(self, worker: Worker):
        self.worker = worker

    def plan(self, photo: dict[str, Any], data: bytes) -> tuple[dict, ReembedResult, bytes | None, tuple[int, int]]:
        """Decide everything for one photo without writing. Returns (rpc params, stats, thumbnail, size)."""
        pipeline = self.worker.pipeline
        result = ReembedResult(photo_id=str(photo["id"]), ok=False)
        analysis = pipeline.analyze(data, thumbnail=not photo.get("thumb_key"))
        tags: list[dict] = photo.get("tags") or []
        mapping, unmatched = match_tags_to_faces(tags, analysis.faces)

        out_tags, delete = [], []
        for t in tags:
            tid = str(t["id"])
            if tid in mapping:
                f = analysis.faces[mapping[tid]]
                out_tags.append({"id": tid, "box": f.box, "score": f.score, "embedding": f.embedding})
                result.matched += 1
                continue
            try:
                region = pipeline.describe_region(data, t["box"])
            except FaceInputError:  # box too small to describe
                region = None
            if region is not None and region.method == "detected":
                out_tags.append({"id": tid, "box": region.box, "score": region.score, "embedding": region.embedding})
                result.recovered += 1
            elif t.get("protected") and region is not None:
                # keep the person's own box: it is what they marked / saw
                out_tags.append({"id": tid, "box": t["box"], "score": None, "embedding": region.embedding})
                result.kept_box += 1
            elif t.get("protected"):
                raise ValueError(f"protected tag {tid} has a box too small to embed")
            else:
                delete.append(tid)
                result.deleted += 1

        # A face recovered by region search may also be an "unmatched" new face: don't park it twice.
        extras = [
            analysis.faces[i]
            for i in unmatched
            if not any(same_face(analysis.faces[i].box, t["box"]) for t in out_tags)
        ]
        result.extras = len(extras)
        params = {
            "p_photo_id": result.photo_id,
            "p_tags": out_tags,
            "p_delete": delete,
            "p_extras": [{"box": f.box, "score": f.score, "embedding": f.embedding} for f in extras],
            "p_width": analysis.width,
            "p_height": analysis.height,
        }
        return params, result, analysis.thumbnail, (analysis.width, analysis.height)

    def process(self, photo: dict[str, Any]) -> ReembedResult:
        started = time.perf_counter()
        w = self.worker
        try:
            data = w.storage.get(photo["storage_key"])
            params, result, thumbnail, _ = self.plan(photo, data)
            uploaded = False
            if thumbnail and not w.settings.dry_run:
                try:
                    w.storage.put_thumbnail(thumb_key_for(photo["storage_key"]), thumbnail)
                    uploaded = True
                except Exception as err:
                    log.warning("thumbnail upload failed for %s: %s", result.photo_id, err)
            if not w.settings.dry_run:
                result.db = w.rpc.call("worker_reembed_photo", **params, p_thumbnail=uploaded) or {}  # type: ignore[union-attr]
            result.ok = True
        except Exception as err:
            result = ReembedResult(photo_id=str(photo["id"]), ok=False, error=f"{type(err).__name__}: {err}"[:500])
            log.exception("re-embed of %s failed", result.photo_id)
            if not w.settings.dry_run and w.rpc is not None:
                try:
                    w.rpc.call("worker_reembed_release", p_photo_id=result.photo_id, p_error=result.error)
                except Exception:
                    log.exception("could not release %s (lease will expire)", result.photo_id)
        result.seconds = round(time.perf_counter() - started, 3)
        return result

    def run(self, limit: int | None = None, preview: bool = False) -> list[ReembedResult]:
        """Phase 1 over every candidate (preview: read-only peek at the first `limit`, nothing written)."""
        w = self.worker
        if w.rpc is None:
            raise RuntimeError("re-embedding needs SUPABASE_URL and SUPABASE_SERVICE_KEY")
        if preview != w.settings.dry_run:
            raise RuntimeError("preview and FACEO_DRY_RUN must agree (preview writes nothing)")
        results: list[ReembedResult] = []
        while limit is None or len(results) < limit:
            if preview:
                batch = limit or w.settings.batch_size
            else:
                batch = w.settings.batch_size if limit is None else min(w.settings.batch_size, limit - len(results))
            rows = w.rpc.call("worker_reembed_claim", p_limit=batch, p_lease_seconds=w.settings.lease_seconds, p_preview=preview) or []
            if not rows:
                break
            for row in rows:
                r = self.process(row)
                results.append(r)
                log.info(
                    "%s ok=%s matched=%d recovered=%d kept_box=%d deleted=%d extras=%d %.1fs %s",
                    r.photo_id, r.ok, r.matched, r.recovered, r.kept_box, r.deleted, r.extras, r.seconds, r.db or "",
                )
            if preview:
                break  # the preview returns the same first photos every time
        return results
