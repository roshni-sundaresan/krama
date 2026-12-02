"""Claude through the Anthropic Messages API, with the API key of the person who started the run.

Streams the response (server-sent events) so long documents do not hit idle-connection limits. Uses only the
standard library. The key is never logged.
"""

from __future__ import annotations

import json
import urllib.error
import urllib.request

from krama_ai.gateway import ModelRequest, ModelResponse
from krama_ai.providers.bedrock import parse_json_object

API_URL = "https://api.anthropic.com/v1/messages"


class AnthropicKeyError(ValueError):
    """The key was rejected or has no access to the model. Not retried (ValueError is non-retryable)."""


class AnthropicProvider:
    name = "anthropic"

    def __init__(self, api_key: str, model: str, max_output_tokens: int = 32000, timeout: float = 1080) -> None:
        # Shown in token usage and on generated documents.
        self.api_key = api_key
        self.model = model
        self.max_output_tokens = max_output_tokens
        self.timeout = timeout

    def generate(self, request: ModelRequest) -> ModelResponse:
        body = {
            "model": self.model,
            "max_tokens": self.max_output_tokens,
            "temperature": 0,
            "stream": True,
            "system": request.system,
            "messages": [{"role": "user", "content": request.prompt}],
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
            },
        )
        text: list[str] = []
        input_tokens = output_tokens = 0
        stop_reason = None
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as res:
                for raw in res:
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
            detail = ""
            try:
                detail = json.loads(e.read().decode("utf-8")).get("error", {}).get("message", "")
            except Exception:  # noqa: BLE001 - best effort detail only
                pass
            if e.code in (401, 403):
                raise AnthropicKeyError(
                    "Anthropic rejected the API key saved in your Krama profile. Update it on the Profile page."
                ) from None
            if e.code == 404:
                raise AnthropicKeyError(
                    f"Model {self.model!r} is not available to this API key. Choose another model on the Profile page."
                ) from None
            if e.code == 400:
                raise ValueError(f"Anthropic refused the request: {detail or 'bad request'}") from None
            raise RuntimeError(f"Anthropic API {e.code}: {detail}") from None  # 429 / 5xx: retried by Temporal
        if stop_reason == "max_tokens":
            raise ValueError(
                "The documents are too large for one pass: Claude reached its output limit. "
                "Split the intake pack or choose a model with a larger output limit."
            )
        return ModelResponse(
            data=parse_json_object("".join(text)),
            provider=self.name,
            model_id=self.model,
            input_tokens=input_tokens,
            output_tokens=output_tokens,
        )
