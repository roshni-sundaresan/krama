"""Chooses the provider per call from the requester's own choices: for each Krama task they pick a provider
(Anthropic, DeepSeek or an OpenAI-compatible service) and a model on their profile. Without a key the default
provider (the placeholder rules) is used."""

from __future__ import annotations

import json
import logging
import threading
import time
import urllib.parse
import urllib.request
from typing import Any

from krama_ai.gateway import ModelProvider, ModelRequest, ModelResponse
from krama_ai.providers.anthropic import AnthropicProvider
from krama_ai.providers.openai_compat import OpenAICompatProvider

log = logging.getLogger(__name__)

# Model task -> Krama capability. Keep in step with AI_TASK_CAPABILITY in packages/shared/src/ai.ts.
TASK_CAPABILITY = {
    "extract_requirements": "brd",
    "fix_requirements": "brd",
    "lens_findings": "brd",
    "draft_brd": "brd",
    "draft_fsd": "fsd",
    "deep_audit": "audit",
    "draft_design": "design",
    "draft_screen_visual": "design",
    "draft_api_spec": "apispec",
    "draft_test_cases": "testcases",
    "chat": "chat",
    "recommend_stack": "architecture",
    "draft_architecture": "architecture",
    "generate_scaffold": "codegen",
}
PROVIDER_NAMES = {
    "anthropic": "Anthropic",
    "deepseek": "DeepSeek",
    "zenmux": "ZenMux",
    "openai_compatible": "OpenAI-compatible service",
}


def output_limits(provider: str, model: str) -> tuple[int, int]:
    """(base, per-part) output-token limits. Each part of an answer may use the larger limit; a cut-off answer is
    continued from where it stopped. DeepSeek V4 allows up to 384K output tokens; current Claude models 128K
    (Haiku 4.5 and older: 64K); unknown models keep 32K per part so the provider never refuses the request."""
    m = model.lower()
    if "deepseek" in m or provider == "deepseek":
        return 64_000, 128_000
    if "claude" in m or provider == "anthropic":
        older = any(x in m for x in ("haiku-4", "-4-5", "-4.5", "3-", "3.")) and "opus-4.5" not in m
        return 32_000, 64_000 if older else 128_000
    return 32_000, 32_000


class PerUserProvider:
    """Looks up the requester's key and model through the API's internal endpoint (cached briefly, never logged)."""

    name = "per-user"

    def __init__(
        self, fallback: ModelProvider, api_url: str | None, internal_token: str | None, ttl: float = 5
    ) -> None:
        self.fallback = fallback
        self.api_url = (api_url or "").rstrip("/")
        self.internal_token = internal_token or ""
        self.ttl = ttl
        self._cache: dict[tuple[str, str], tuple[float, dict[str, Any]]] = {}
        self._lock = threading.Lock()

    def _credentials(self, user_id: str, capability: str) -> dict[str, Any]:
        key = (user_id, capability)
        with self._lock:
            hit = self._cache.get(key)
            if hit and hit[0] > time.monotonic():
                return hit[1]
        if not self.api_url or not self.internal_token:
            return {"provider": "rules"}
        query = urllib.parse.urlencode({"capability": capability})
        req = urllib.request.Request(
            f"{self.api_url}/api/internal/ai-credentials/{urllib.parse.quote(user_id)}?{query}",
            headers={"x-krama-internal-token": self.internal_token},
        )
        try:
            with urllib.request.urlopen(req, timeout=10) as res:
                creds = json.loads(res.read().decode("utf-8"))
        except Exception as e:  # noqa: BLE001 - fall back to the default provider
            log.warning("could not read AI credentials for %s: %s", user_id, type(e).__name__)
            creds = {"provider": "rules"}
        with self._lock:
            self._cache[key] = (time.monotonic() + self.ttl, creds)
        return creds

    def generate(self, request: ModelRequest) -> ModelResponse:
        user_id = str(request.payload.get("requestedBy") or "")
        capability = TASK_CAPABILITY.get(request.task, "brd")
        creds = self._credentials(user_id, capability) if user_id else {"provider": "rules"}
        provider = creds.get("provider")
        if creds.get("error"):
            raise ValueError(str(creds["error"]))
        if provider in PROVIDER_NAMES and creds.get("apiKey"):
            model = str(creds.get("model") or "")
            if not model:
                raise ValueError("Choose a model for this task on your Krama profile.")
            if creds.get("protocol") == "anthropic":
                first, ceiling = output_limits(str(provider), model)
                return AnthropicProvider(str(creds["apiKey"]), model, first, ceiling).generate(request)
            name = PROVIDER_NAMES[str(provider)]
            first, ceiling = output_limits(str(provider), model)
            return OpenAICompatProvider(
                name, str(creds.get("baseUrl") or ""), str(creds["apiKey"]), model, first, ceiling
            ).generate(request)
        return self.fallback.generate(request)
