"""Tiny PostgREST RPC client for the worker's service-role functions."""

from __future__ import annotations

from typing import Any

import httpx


class RpcError(RuntimeError):
    def __init__(self, fn: str, status: int, body: str):
        super().__init__(f"{fn}: HTTP {status}: {body[:300]}")
        self.status = status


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
