"""Run the worker on this machine, for testing against a real Supabase project.

    python -m faceo_worker.local_server            # http://localhost:8000
    python -m faceo_worker.local_server --port 8001 --poll 3

Same HTTP app as on Modal. The hosted database can't reach localhost, so
nothing wakes this worker after an upload: a background thread drains the
queue every few seconds instead (and right away when /process is called).
Needs SUPABASE_* and R2_* in worker/.env, plus ALLOWED_ORIGINS for the
browser's origin (e.g. http://localhost:5173).
"""

from __future__ import annotations

import argparse
import logging
import threading
from typing import Callable

log = logging.getLogger("faceo.local")


class QueuePoller:
    """Drains the queue on a timer, or sooner when woken. One run at a time."""

    def __init__(self, drain: Callable[[], list], interval: float) -> None:
        self._drain = drain
        self._interval = interval
        self._wake = threading.Event()
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._loop, name="queue-poller", daemon=True)

    def start(self) -> None:
        self._thread.start()

    def wake(self) -> None:
        self._wake.set()

    def stop(self, timeout: float | None = None) -> None:
        self._stop.set()
        self._wake.set()
        self._thread.join(timeout)

    def run_once(self) -> None:
        try:
            results = self._drain()
        except Exception:  # keep polling: a network blip must not kill the thread
            log.exception("queue run failed")
            return
        if results:
            log.info("processed %d photo(s), %d failed", len(results), sum(not r.ok for r in results))

    def _loop(self) -> None:
        while not self._stop.is_set():
            self.run_once()
            self._wake.wait(self._interval)
            self._wake.clear()


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="faceo_worker.local_server")
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8000)
    ap.add_argument("--poll", type=float, default=5.0, help="seconds between queue checks")
    args = ap.parse_args(argv)

    import uvicorn

    from .api import create_app, services_from_settings
    from .config import Settings
    from .jobs import Worker

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    logging.getLogger("httpx").setLevel(logging.WARNING)  # one line per RPC call is too noisy here
    settings = Settings.from_env()
    if settings.dry_run:
        print("FACEO_DRY_RUN is set: the local server claims photos, unset it first")
        return 2

    # The queue gets its own models: the API serialises its own model calls,
    # and the two must not share a YuNet object across threads.
    queue_worker = Worker.from_settings(settings)
    poller = QueuePoller(lambda: queue_worker.run_queue(sleep=lambda _s: None), args.poll)
    poller.start()
    app = create_app(settings, trigger=poller.wake, services=lambda: services_from_settings(settings))
    try:
        uvicorn.run(app, host=args.host, port=args.port)
    finally:
        poller.stop(timeout=5)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
