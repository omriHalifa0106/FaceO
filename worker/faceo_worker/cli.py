"""Local runs of the worker.

  # analyse photos straight from R2 (public URL, no database, no secrets):
  python -m faceo_worker.cli analyze groups/<group>/<photo>.jpg [...]
  # or local files:
  python -m faceo_worker.cli analyze --file C:/photos/a.jpg [...]

  # drain the real queue once (needs SUPABASE_* and R2_* in worker/.env):
  python -m faceo_worker.cli run-queue

  # re-embedding (migration 20261215000000_face_reembed.sql):
  python -m faceo_worker.cli reembed --preview 5   # read-only: what would happen to 5 photos
  python -m faceo_worker.cli reembed               # phase 1, all photos
  python -m faceo_worker.cli reembed-users         # phase 2
  python -m faceo_worker.cli reembed-finish        # phase 3
"""

from __future__ import annotations

import argparse
import json
import logging
import sys
from dataclasses import replace
from pathlib import Path

from .config import Settings
from .jobs import Worker
from .pipeline import Pipeline
from .reembed import Reembedder


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="faceo_worker")
    sub = ap.add_subparsers(dest="cmd", required=True)
    a = sub.add_parser("analyze", help="dry run: analyse photos, write nothing")
    a.add_argument("keys", nargs="*", help="R2 storage keys")
    a.add_argument("--file", action="append", default=[], type=Path, help="local image file (repeatable)")
    sub.add_parser("run-queue", help="claim + process pending photos (writes to the database and R2)")
    r = sub.add_parser("reembed", help="phase 1: re-embed photos processed by the browser model")
    r.add_argument("--preview", type=int, metavar="N", help="read-only: plan the first N photos, write nothing")
    r.add_argument("--limit", type=int, help="stop after this many photos")
    sub.add_parser("reembed-users", help="phase 2: v2 face profiles from re-embedded faces")
    f = sub.add_parser("reembed-finish", help="phase 3: match parked faces, map 'not me' rejections")
    f.add_argument("--force", action="store_true", help="finish even if some photos could not be re-embedded")
    args = ap.parse_args(argv)

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    settings = Settings.from_env()

    if args.cmd == "analyze":
        pipeline = Pipeline()
        out = []
        for path in args.file:
            res = pipeline.analyze(path.read_bytes(), thumbnail=False)
            out.append({"file": str(path), "faces": len(res.faces), "rotation": res.rotation, "seconds": round(res.timings["total"], 2), "boxes": [f.box for f in res.faces]})
        if args.keys:
            worker = Worker.from_settings(replace(settings, dry_run=True), pipeline)
            for key in args.keys:
                r = worker.process({"id": key, "storage_key": key, "thumb_key": None})
                out.append({"key": key, "ok": r.ok, "faces": r.faces, "rotation": r.rotation, "seconds": r.seconds, "error": r.error})
        print(json.dumps(out, indent=1, ensure_ascii=False))
        return 0

    if args.cmd == "reembed" and args.preview:
        worker = Worker.from_settings(replace(settings, dry_run=True))
        results = Reembedder(worker).run(limit=args.preview, preview=True)
        print(json.dumps([r.__dict__ for r in results], indent=1, default=str))
        return 0

    if settings.dry_run:
        print(f"FACEO_DRY_RUN is set: {args.cmd} would write nothing; unset it (or use reembed --preview)", file=sys.stderr)
        return 2
    worker = Worker.from_settings(settings)
    if args.cmd == "reembed":
        results = Reembedder(worker).run(limit=args.limit)
        totals = {k: sum(getattr(r, k) for r in results) for k in ("matched", "recovered", "kept_box", "deleted", "extras")}
        print(json.dumps({"photos": len(results), "failed": [r.photo_id for r in results if not r.ok], **totals}, indent=1))
        return 0
    if args.cmd == "reembed-users":
        rows = worker.rpc.call("worker_reembed_user_references") or []  # type: ignore[union-attr]
        print(json.dumps({"users": len(rows), "derived": sum(r["derived"] for r in rows), "need_reenroll": sum(not r["derived"] for r in rows)}, indent=1))
        return 0
    if args.cmd == "reembed-finish":
        print(json.dumps(worker.rpc.call("worker_reembed_finish", p_force=args.force), indent=1))  # type: ignore[union-attr]
        return 0
    results = worker.run_queue()
    print(json.dumps({"processed": len(results), "failed": sum(not r.ok for r in results)}, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
