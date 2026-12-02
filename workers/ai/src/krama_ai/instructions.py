"""Krama memory for model calls: the standing instructions that apply to this project and task, read live from
the API for every call, so an instruction added during a run applies to the stages that follow."""

from __future__ import annotations

import json
import logging
import urllib.parse
import urllib.request
from typing import Any

log = logging.getLogger(__name__)


class InstructionSource:
    def __init__(self, api_url: str | None, internal_token: str | None) -> None:
        self.api_url = (api_url or "").rstrip("/")
        self.internal_token = internal_token or ""

    def get(self, project_id: str, capability: str) -> list[dict[str, Any]]:
        if not (self.api_url and self.internal_token and project_id):
            return []
        url = (
            f"{self.api_url}/api/internal/ai-instructions/{urllib.parse.quote(project_id)}?"
            f"{urllib.parse.urlencode({'capability': capability})}"
        )
        req = urllib.request.Request(url, headers={"x-krama-internal-token": self.internal_token})
        try:
            with urllib.request.urlopen(req, timeout=10) as res:
                data = json.loads(res.read().decode("utf-8"))
            items = data.get("instructions") or []
            return [i for i in items if isinstance(i, dict) and i.get("text")]
        except Exception as e:  # noqa: BLE001 - memory is helpful, never blocking
            log.warning("could not read Krama memory for %s: %s", project_id, type(e).__name__)
            return []
