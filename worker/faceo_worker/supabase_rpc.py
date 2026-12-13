"""Tiny PostgREST RPC client for the worker's service-role functions."""

from __future__ import annotations

import json
from typing import Any

import httpx


class RpcError(RuntimeError):
    def __init__(self, fn: str, status: int, body: str):
        super().__init__(f"{fn}: HTTP {status}: {body[:300]}")
        self.status = status
        # PostgREST error body: {"code": "23505", "message": "...", ...}
        try:
            parsed = json.loads(body)
        except ValueError:
            parsed = {}
        self.code: str | None = parsed.get("code") if isinstance(parsed, dict) else None
        self.db_message: str | None = parsed.get("message") if isinstance(parsed, dict) else None


class SupabaseRpc:
    def __init__(self, url: str, key: str, client: httpx.Client | None = None, timeout: float = 30.0):
        self._base = f"{url.rstrip('/')}/rest/v1/rpc/"
        headers = {"apikey": key, "Content-Type": "application/json"}
        # Legacy service_role keys are JWTs and go in Authorization too; the newer
        # sb_secret_ keys are not JWTs and must only be sent as apikey.
        if key.startswith("eyJ"):
            headers["Authorization"] = f"Bearer {key}"
        self._client = client or httpx.Client(timeout=timeout)
        self._headers = headers

    def call(self, fn: str, **params: Any) -> Any:
        res = self._client.post(self._base + fn, json=params, headers=self._headers)
        if res.status_code >= 400:
            raise RpcError(fn, res.status_code, res.text)
        return res.json() if res.content else None


def _key_headers(key: str) -> dict[str, str]:
    headers = {"apikey": key}
    if key.startswith("eyJ"):
        headers["Authorization"] = f"Bearer {key}"
    return headers


class SupabaseUserApi:
    """Calls made AS the signed-in user (anon key + their JWT), so RLS decides what they may see."""

    def __init__(self, url: str, anon_key: str, client: httpx.Client | None = None):
        self._url = url.rstrip("/")
        self._anon = anon_key
        self._client = client or httpx.Client(timeout=15.0)

    def _headers(self, token: str) -> dict[str, str]:
        return {"apikey": self._anon, "Authorization": f"Bearer {token}"}

    def user_id(self, token: str) -> str | None:
        """The user behind a JWT, checked by Supabase Auth (expired / revoked -> None)."""
        res = self._client.get(f"{self._url}/auth/v1/user", headers=self._headers(token))
        if res.status_code != 200:
            return None
        uid = res.json().get("id")
        return str(uid) if uid else None

    def photo(self, token: str, photo_id: str) -> dict | None:
        """The photo if the user is a member of its group (photos_select RLS), else None."""
        res = self._client.get(
            f"{self._url}/rest/v1/photos",
            params={"id": f"eq.{photo_id}", "select": "id,group_id,storage_key"},
            headers=self._headers(token),
        )
        if res.status_code != 200:
            return None
        rows = res.json()
        return rows[0] if rows else None


class SupabaseAdmin:
    """Service-role reads the worker needs outside the RPCs."""

    def __init__(self, url: str, key: str, client: httpx.Client | None = None):
        self._url = url.rstrip("/")
        self._headers = _key_headers(key)
        self._client = client or httpx.Client(timeout=15.0)

    def has_face_consent(self, user_id: str) -> bool:
        res = self._client.get(
            f"{self._url}/rest/v1/users",
            params={"id": f"eq.{user_id}", "select": "face_consent_at"},
            headers=self._headers,
        )
        res.raise_for_status()
        rows = res.json()
        return bool(rows and rows[0].get("face_consent_at"))
