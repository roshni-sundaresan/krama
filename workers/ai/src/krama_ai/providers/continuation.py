"""Answers longer than a model's output limit: when an answer is cut off, Krama asks the model to continue from
where it stopped and joins the parts, until the answer is complete. No step fails because a document is long."""

from __future__ import annotations

import logging
import re
from collections.abc import Callable

from krama_ai.gateway import ModelResponse
from krama_ai.providers.bedrock import parse_json_object

log = logging.getLogger(__name__)

CONTINUE = (
    "Your previous answer was cut off by the output limit. Continue it exactly where it stopped: output only the "
    "remaining characters of the same JSON, starting with the very next character. Do not repeat anything already "
    "written, do not restart the JSON, and add no explanation or code fences."
)
# A safety stop against a model that never finishes (far beyond any real document).
MAX_ROUNDS = 40

Once = Callable[[list[dict[str, str]], bool], tuple[str, int, int, bool]]


def join_parts(prev: str, nxt: str) -> str:
    """Appends a continuation, dropping a code fence and any overlap the model repeated."""
    nxt = re.sub(r"^\s*```(?:json)?[ \t]*\n?", "", nxt)
    nxt = re.sub(r"\s*```\s*$", "", nxt)
    for k in range(min(len(prev), len(nxt), 600), 15, -1):
        if prev.endswith(nxt[:k]):
            return prev + nxt[k:]
    return prev + nxt


def generate_with_continuation(once: Once, provider: str, model: str) -> ModelResponse:
    """once(extra_messages, json_mode) -> (text, input tokens, output tokens, cut off?)."""
    text, tin, tout, cut = once([], True)
    rounds = 1
    while cut and rounds < MAX_ROUNDS:
        log.info("%s answer cut off after %s parts; continuing where it stopped", provider, rounds)
        extra = [{"role": "assistant", "content": text}, {"role": "user", "content": CONTINUE}]
        more, a, b, cut = once(extra, False)
        text, tin, tout, rounds = join_parts(text, more), tin + a, tout + b, rounds + 1
    if cut:
        raise ValueError(f"{provider} kept writing past {MAX_ROUNDS} continuation parts without finishing; try again.")
    return ModelResponse(
        data=parse_json_object(text), provider=provider, model_id=model, input_tokens=tin, output_tokens=tout
    )
