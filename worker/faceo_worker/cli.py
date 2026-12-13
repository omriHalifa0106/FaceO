"""Local runs of the worker.

  # analyse photos straight from R2 (public URL, no database, no secrets):
  python -m faceo_worker.cli analyze groups/<group>/<photo>.jpg [...]
  # or local files:
  python -m faceo_worker.cli analyze --file C:/photos/a.jpg [...]

  # drain the real queue once (needs SUPABASE_* and R2_* in worker/.env):
  python -m faceo_worker.cli run-queue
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


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="faceo_worker")
    sub = ap.add_subparsers(dest="cmd", required=True)
    a = sub.add_parser("analyze", help="dry run: analyse photos, write nothing")
    a.add_argument("keys", nargs="*", help="R2 storage keys")
    a.add_argument("--file", action="append", default=[], type=Path, help="local image file (repeatable)")
    sub.add_parser("run-queue", help="claim + process pending photos (writes to the database and R2)")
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

    if settings.dry_run:
        print("FACEO_DRY_RUN is set: run-queue would write nothing; unset it to process the queue", file=sys.stderr)
        return 2
    results = Worker.from_settings(settings).run_queue()
    print(json.dumps({"processed": len(results), "failed": sum(not r.ok for r in results)}, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
