"""OpenAI-style chat completions: DeepSeek and any OpenAI-compatible service, with the requester's own key.

Streams the response (server-sent events) and asks for a JSON object. Uses only the standard library; the key is
never logged.
"""

from __future__ import annotations

import json
import logging
import urllib.error
import urllib.request

from krama_ai.gateway import ModelRequest, ModelResponse
from krama_ai.providers.bedrock import parse_json_object
from krama_ai.providers.http_errors import USER_AGENT, http_error_detail, raise_for_status

log = logging.getLogger(__name__)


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
                # Some API gateways refuse Python's default "Python-urllib" user agent with HTTP 403.
                "user-agent": USER_AGENT,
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
            detail = http_error_detail(e)
            log.warning("%s HTTP %s for model %s: %s", self.name, e.code, self.model, detail)
            raise_for_status(self.name, self.model, e.code, detail)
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
