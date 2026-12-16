"""Claude through the Anthropic Messages API, with the API key of the person who started the run.

Streams the response (server-sent events) so long documents do not hit idle-connection limits. Uses only the
standard library. The key is never logged.
"""

from __future__ import annotations

import json
import logging
import urllib.error
import urllib.request

from krama_ai.gateway import ModelRequest, ModelResponse
from krama_ai.providers.continuation import generate_with_continuation
from krama_ai.providers.http_errors import USER_AGENT, ProviderKeyError, http_error_detail, raise_for_status
from krama_ai.providers.progress import beating, tick

API_URL = "https://api.anthropic.com/v1/messages"


log = logging.getLogger(__name__)


# Kept for older imports; the worker now raises ProviderKeyError for refused keys.
AnthropicKeyError = ProviderKeyError


class AnthropicProvider:
    name = "anthropic"

    def __init__(
        self, api_key: str, model: str, max_output_tokens: int = 32000, ceiling: int = 64000, timeout: float = 1080
    ) -> None:
        self.api_key = api_key
        self.model = model
        self.max_output_tokens = max_output_tokens
        self.ceiling = ceiling
        self.timeout = timeout

    def _once(
        self, request: ModelRequest, max_tokens: int, extra: list[dict[str, str]] | None = None, json_mode: bool = True
    ) -> tuple[str, int, int, bool]:
        """One streamed call. Returns the text, input and output tokens, and whether it stopped at the limit."""
        body = {
            "model": self.model,
            "max_tokens": max_tokens,
            "temperature": 0,
            "stream": True,
            "system": request.system,
            "messages": [{"role": "user", "content": request.prompt}, *(extra or [])],
        }
        req = urllib.request.Request(
            API_URL,
            data=json.dumps(body).encode("utf-8"),
            method="POST",
            headers={
                "x-api-key": self.api_key,
                "anthropic-version": "2023-06-01",
                "content-type": "application/json",
                "accept": "text/event-stream",
                "user-agent": USER_AGENT,
            },
        )
        text: list[str] = []
        input_tokens = output_tokens = 0
        stop_reason = None
        try:
            with beating(), urllib.request.urlopen(req, timeout=self.timeout) as res:
                for raw in res:
                    tick()
                    line = raw.decode("utf-8").strip()
                    if not line.startswith("data:"):
                        continue
                    event = json.loads(line[5:].strip() or "{}")
                    kind = event.get("type")
                    if kind == "message_start":
                        usage = event.get("message", {}).get("usage", {})
                        cached = int(usage.get("cache_read_input_tokens", 0) or 0)
                        input_tokens = int(usage.get("input_tokens", 0)) + cached
                    elif kind == "content_block_delta" and event.get("delta", {}).get("type") == "text_delta":
                        text.append(event["delta"].get("text", ""))
                    elif kind == "message_delta":
                        output_tokens = int(event.get("usage", {}).get("output_tokens", output_tokens))
                        stop_reason = event.get("delta", {}).get("stop_reason", stop_reason)
                    elif kind == "error":
                        raise RuntimeError(f"Anthropic error: {event.get('error', {}).get('message', 'unknown')}")
        except urllib.error.HTTPError as e:
            detail = http_error_detail(e)
            log.warning("%s HTTP %s for model %s: %s", "Anthropic", e.code, self.model, detail)
            raise_for_status("Anthropic", self.model, e.code, detail)
        return "".join(text), input_tokens, output_tokens, stop_reason == "max_tokens"

    def generate(self, request: ModelRequest) -> ModelResponse:
        """Long answers never fail: a cut-off answer is continued from where it stopped and the parts are joined."""
        return generate_with_continuation(
            lambda extra, json_mode: self._once(request, max(self.max_output_tokens, self.ceiling), extra, json_mode),
            self.name,
            self.model,
        )
