"""Chooses the provider per call: Claude with the requester's own API key when they saved one, else the default."""

from __future__ import annotations

import json
import logging
import threading
import time
import urllib.request
from typing import Any

from krama_ai.gateway import ModelProvider, ModelRequest, ModelResponse
from krama_ai.providers.anthropic import AnthropicProvider

log = logging.getLogger(__name__)


class PerUserProvider:
    """Looks up the requester's key through the API's internal endpoint (cached briefly, never logged)."""

    name = "per-user"

    def __init__(
        self, fallback: ModelProvider, api_url: str | None, internal_token: str | None, ttl: float = 5
    ) -> None:
        self.fallback = fallback
        self.api_url = (api_url or "").rstrip("/")
        self.internal_token = internal_token or ""
        self.ttl = ttl
        self._cache: dict[str, tuple[float, dict[str, Any]]] = {}
        self._lock = threading.Lock()

    def _credentials(self, user_id: str) -> dict[str, Any]:
        with self._lock:
            hit = self._cache.get(user_id)
            if hit and hit[0] > time.monotonic():
                return hit[1]
        if not self.api_url or not self.internal_token:
            return {"provider": "stub"}
        req = urllib.request.Request(
            f"{self.api_url}/api/internal/ai-credentials/{user_id}",
            headers={"x-krama-internal-token": self.internal_token},
        )
        try:
            with urllib.request.urlopen(req, timeout=10) as res:
                creds = json.loads(res.read().decode("utf-8"))
        except Exception as e:  # noqa: BLE001 - fall back to the default provider
            log.warning("could not read AI credentials for %s: %s", user_id, type(e).__name__)
            creds = {"provider": "stub"}
        with self._lock:
            self._cache[user_id] = (time.monotonic() + self.ttl, creds)
        return creds

    def generate(self, request: ModelRequest) -> ModelResponse:
        user_id = str(request.payload.get("requestedBy") or "")
        creds = self._credentials(user_id) if user_id else {"provider": "stub"}
        if creds.get("provider") == "anthropic" and creds.get("apiKey"):
            model = str(creds.get("model") or "claude-sonnet-4-5")
            return AnthropicProvider(str(creds["apiKey"]), model).generate(request)
        return self.fallback.generate(request)
