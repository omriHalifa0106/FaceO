"""Modal deployment of the face worker (CPU only).

    modal deploy modal_app.py          # from the worker/ directory

Secret "faceo-worker" must hold: SUPABASE_URL, SUPABASE_SERVICE_KEY,
SUPABASE_ANON_KEY, R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY,
R2_BUCKET, WORKER_WEBHOOK_SECRET, ALLOWED_ORIGINS (the web app's origin).

Nothing here runs on a schedule: the database wakes the worker (pg_net on new
photos, pg_cron sweep only when photos are stuck), so idle time costs nothing.
"""

from __future__ import annotations

from pathlib import Path

import modal

HERE = Path(__file__).parent

image = (
    modal.Image.debian_slim(python_version="3.11")
    .pip_install_from_requirements(str(HERE / "requirements.txt"))
    .env({"FACEO_MODEL_DIR": "/models", "FACEO_THREADS": "4"})
    # copy=True: the next build step imports the package to bake the models into the image
    .add_local_python_source("faceo_worker", copy=True)
    # The package is copied to /root, which build steps don't run from
    .run_commands("cd /root && python -m faceo_worker.models")
)

app = modal.App("faceo-face-worker", image=image, secrets=[modal.Secret.from_name("faceo-worker")])

_worker = None


def _get_worker():
    global _worker
    if _worker is None:
        from faceo_worker.config import Settings
        from faceo_worker.jobs import Worker

        _worker = Worker.from_settings(Settings.from_env())
    return _worker


@app.function(cpu=4.0, memory=3072, timeout=1800, max_containers=2, scaledown_window=60)
def run_queue() -> dict:
    import logging

    logging.basicConfig(level=logging.INFO)
    results = _get_worker().run_queue()
    return {"processed": len(results), "failed": sum(not r.ok for r in results)}


@app.function(cpu=4.0, memory=3072, timeout=86400, max_containers=2)
def reembed_all() -> dict:
    """Phase 1 of re-embedding, run by hand: `modal run modal_app.py::reembed_all`."""
    import logging

    from faceo_worker.reembed import Reembedder

    logging.basicConfig(level=logging.INFO)
    results = Reembedder(_get_worker()).run()
    return {"photos": len(results), "failed": [r.photo_id for r in results if not r.ok]}


# /process only spawns run_queue; /enroll and /manual-face run the models here
# (a few seconds' cold start after idle: models load on the first user request).
@app.function(cpu=2.0, memory=2048, max_containers=2, scaledown_window=120)
@modal.concurrent(max_inputs=8)
@modal.asgi_app()
def web():
    from faceo_worker.api import create_app, services_from_settings
    from faceo_worker.config import Settings

    settings = Settings.from_env()
    return create_app(settings, trigger=lambda: run_queue.spawn(), services=lambda: services_from_settings(settings))
