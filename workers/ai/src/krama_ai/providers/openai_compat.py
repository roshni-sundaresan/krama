"""OpenAI-style chat completions: DeepSeek and any OpenAI-compatible service, with the requester's own key.

Streams the response (server-sent events) and asks for a JSON object. Uses only the standard library; the key is
never logged.
"""

from __future__ import annotations

import json
import urllib.error
import urllib.request

from krama_ai.gateway import ModelRequest, ModelResponse
from krama_ai.providers.anthropic import AnthropicKeyError
from krama_ai.providers.bedrock import parse_json_object


class OpenAICompatProvider:
    def __init__(
        self,
        name: str,
        base_url: str,
        api_key: str,
        model: str,
        max_output_tokens: int = 32000,
        timeout: float = 1080,
    ) -> None:
        self.name = name
        self.url = base_url.rstrip("/") + "/chat/completions"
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
            "stream_options": {"include_usage": True},
            "response_format": {"type": "json_object"},
            "messages": [
                {"role": "system", "content": request.system},
                {"role": "user", "content": request.prompt},
            ],
        }
        req = urllib.request.Request(
            self.url,
            data=json.dumps(body).encode("utf-8"),
            method="POST",
            headers={
                "authorization": f"Bearer {self.api_key}",
                "content-type": "application/json",
                "accept": "text/event-stream",
            },
        )
        text: list[str] = []
        input_tokens = output_tokens = 0
        finish = None
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as res:
                for raw in res:
                    line = raw.decode("utf-8").strip()
                    if not line.startswith("data:"):
                        continue
                    data = line[5:].strip()
                    if data == "[DONE]":
                        break
                    event = json.loads(data or "{}")
                    for choice in event.get("choices") or []:
                        delta = choice.get("delta") or {}
                        if delta.get("content"):
                            text.append(delta["content"])
                        finish = choice.get("finish_reason") or finish
                    usage = event.get("usage") or {}
                    if usage:
                        input_tokens = int(usage.get("prompt_tokens", input_tokens) or 0)
                        output_tokens = int(usage.get("completion_tokens", output_tokens) or 0)
        except urllib.error.HTTPError as e:
            detail = ""
            try:
                detail = json.loads(e.read().decode("utf-8")).get("error", {}).get("message", "")
            except Exception:  # noqa: BLE001 - best effort detail only
                pass
            if e.code in (401, 403):
                raise AnthropicKeyError(
                    f"{self.name} rejected the API key saved in your Krama profile. Update it on the Profile page."
                ) from None
            if e.code == 402:
                raise AnthropicKeyError(
                    f"{self.name}: the account has no balance left. Top it up and try again."
                ) from None
            if e.code in (400, 404, 422):
                raise ValueError(f"{self.name} refused the request ({self.model}): {detail or 'bad request'}") from None
            raise RuntimeError(f"{self.name} API {e.code}: {detail}") from None  # 429 / 5xx: retried by Temporal
        if finish == "length":
            raise ValueError(
                f"{self.name} reached its output limit before finishing. Split the documents or choose a larger model."
            )
        return ModelResponse(
            data=parse_json_object("".join(text)),
            provider=self.name,
            model_id=self.model,
            input_tokens=input_tokens,
            output_tokens=output_tokens,
        )
