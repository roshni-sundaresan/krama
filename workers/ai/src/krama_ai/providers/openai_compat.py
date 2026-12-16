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
from krama_ai.providers.continuation import generate_with_continuation
from krama_ai.providers.http_errors import USER_AGENT, http_error_detail, raise_for_status
from krama_ai.providers.progress import beating, tick

log = logging.getLogger(__name__)


class OpenAICompatProvider:
    def __init__(
        self,
        name: str,
        base_url: str,
        api_key: str,
        model: str,
        max_output_tokens: int = 32000,
        ceiling: int = 64000,
        timeout: float = 1080,
    ) -> None:
        self.name = name
        self.url = base_url.rstrip("/") + "/chat/completions"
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
            "stream_options": {"include_usage": True},
            "messages": [
                {"role": "system", "content": request.system},
                {"role": "user", "content": request.prompt},
                *(extra or []),
            ],
        }
        if json_mode:  # a continuation is the rest of a JSON text, not a JSON object of its own
            body["response_format"] = {"type": "json_object"}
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
            with beating(), urllib.request.urlopen(req, timeout=self.timeout) as res:
                for raw in res:
                    tick()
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
        return "".join(text), input_tokens, output_tokens, finish == "length"

    def generate(self, request: ModelRequest) -> ModelResponse:
        """Long answers never fail: a cut-off answer is continued from where it stopped and the parts are joined."""
        return generate_with_continuation(
            lambda extra, json_mode: self._once(request, max(self.max_output_tokens, self.ceiling), extra, json_mode),
            self.name,
            self.model,
        )
