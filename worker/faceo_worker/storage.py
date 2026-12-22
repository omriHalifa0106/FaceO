"""Photo originals and thumbnails in Cloudflare R2."""

from __future__ import annotations

import re
from typing import Protocol

import httpx

MAX_PHOTO_BYTES = 25 * 1024 * 1024  # same cap as the r2-presign upload


def thumb_key_for(storage_key: str) -> str:
    """Must match public.thumb_key_for() in SQL and thumbKeyFor() in r2-presign."""
    return re.sub(r"\.[A-Za-z0-9]+$", "", storage_key) + ".thumb.jpg"


class PhotoStorage(Protocol):
    def get(self, key: str) -> bytes: ...
    def put_thumbnail(self, key: str, data: bytes) -> None: ...


THUMB_CACHE_CONTROL = "public, max-age=31536000, immutable"


class R2Storage:
    """Read originals / write thumbnails with the S3 API (no public-URL rate limits)."""

    def __init__(self, account_id: str, access_key_id: str, secret_access_key: str, bucket: str):
        import boto3  # only needed with credentials
        from botocore.config import Config

        self._bucket = bucket
        self._s3 = boto3.client(
            "s3",
            endpoint_url=f"https://{account_id}.r2.cloudflarestorage.com",
            aws_access_key_id=access_key_id,
            aws_secret_access_key=secret_access_key,
            region_name="auto",
            config=Config(retries={"max_attempts": 3, "mode": "standard"}),
        )

    def get(self, key: str) -> bytes:
        obj = self._s3.get_object(Bucket=self._bucket, Key=key)
        if obj["ContentLength"] > MAX_PHOTO_BYTES:
            raise ValueError("Photo is larger than 25 MB")
        return obj["Body"].read()

    def put_thumbnail(self, key: str, data: bytes) -> None:
        self._s3.put_object(
            Bucket=self._bucket,
            Key=key,
            Body=data,
            ContentType="image/jpeg",
            # Keys are unique and never rewritten: browsers and any CDN in front may keep it for good.
            CacheControl=THUMB_CACHE_CONTROL,
        )


class PublicReadOnlyStorage:
    """Local dry runs without R2 credentials: download through the bucket's public URL."""

    def __init__(self, public_url: str, client: httpx.Client | None = None):
        self._base = public_url.rstrip("/")
        self._client = client or httpx.Client(timeout=60.0, follow_redirects=True)

    def get(self, key: str) -> bytes:
        res = self._client.get(f"{self._base}/{key}")
        res.raise_for_status()
        if len(res.content) > MAX_PHOTO_BYTES:
            raise ValueError("Photo is larger than 25 MB")
        return res.content

    def put_thumbnail(self, key: str, data: bytes) -> None:
        raise RuntimeError("read-only storage: R2 credentials are needed to upload thumbnails")
