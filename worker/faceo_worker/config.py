"""Worker settings from the environment (Modal secret in production, worker/.env locally)."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path


def load_dotenv(path: Path) -> None:
    """Minimal KEY=VALUE loader for local runs; real env vars win."""
    if not path.exists():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


def _flag(name: str) -> bool:
    return os.environ.get(name, "").strip().lower() in {"1", "true", "yes", "on"}


@dataclass(frozen=True)
class Settings:
    supabase_url: str | None
    # service_role key (legacy JWT) or the newer sb_secret_ key: never ship to a client
    service_key: str | None
    # Public anon / publishable key: user-context calls (their JWT + RLS)
    anon_key: str | None
    r2_account_id: str | None
    r2_access_key_id: str | None
    r2_secret_access_key: str | None
    r2_bucket: str | None
    # Public base URL of the bucket: read-only fallback when no R2 credentials (local dry runs)
    r2_public_url: str | None
    # Shared secret the database sends with each wake-up call
    webhook_secret: str | None
    # Analyse only: no claims, no uploads, no database writes
    dry_run: bool
    # Browser origins allowed to call /enroll and /manual-face
    allowed_origins: tuple[str, ...] = ()
    batch_size: int = 4
    lease_seconds: int = 300
    # Stop a queue run after this many photos so one container can't run forever
    max_photos_per_run: int = 500

    @classmethod
    def from_env(cls) -> "Settings":
        load_dotenv(Path(__file__).resolve().parent.parent / ".env")
        env = os.environ.get
        return cls(
            supabase_url=(env("SUPABASE_URL") or "").rstrip("/") or None,
            service_key=env("SUPABASE_SERVICE_KEY") or None,
            anon_key=env("SUPABASE_ANON_KEY") or None,
            r2_account_id=env("R2_ACCOUNT_ID") or None,
            r2_access_key_id=env("R2_ACCESS_KEY_ID") or None,
            r2_secret_access_key=env("R2_SECRET_ACCESS_KEY") or None,
            r2_bucket=env("R2_BUCKET") or None,
            r2_public_url=(env("R2_PUBLIC_URL") or "").rstrip("/") or None,
            webhook_secret=env("WORKER_WEBHOOK_SECRET") or None,
            dry_run=_flag("FACEO_DRY_RUN"),
            allowed_origins=tuple(o.strip().rstrip("/") for o in (env("ALLOWED_ORIGINS") or "").split(",") if o.strip()),
            batch_size=int(env("FACEO_BATCH_SIZE") or 4),
            lease_seconds=int(env("FACEO_LEASE_SECONDS") or 300),
            max_photos_per_run=int(env("FACEO_MAX_PHOTOS_PER_RUN") or 500),
        )

    @property
    def has_r2_credentials(self) -> bool:
        return all((self.r2_account_id, self.r2_access_key_id, self.r2_secret_access_key, self.r2_bucket))
