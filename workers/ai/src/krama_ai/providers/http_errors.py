"""Turns provider HTTP errors into messages a person can act on. The API key is never logged or shown."""

from __future__ import annotations

import json
import urllib.error

USER_AGENT = "Krama-AI-Worker/1.0 (+https://idealake.com)"


class ProviderKeyError(ValueError):
    """The provider refused the key or the account. Not retried (ValueError is non-retryable)."""


def http_error_detail(e: urllib.error.HTTPError) -> str:
    """The provider's own error message, or the start of the response body."""
    try:
        raw = e.read().decode("utf-8", "replace")
    except Exception:  # noqa: BLE001 - best effort detail only
        return ""
    try:
        body = json.loads(raw)
        err = body.get("error", body) if isinstance(body, dict) else body
        if isinstance(err, dict):
            return str(err.get("message") or err.get("type") or err)[:300]
        return str(err)[:300]
    except ValueError:
        text = " ".join(raw.split())
        return (
            ("HTML page (likely a proxy, firewall or gateway): " + text[:160])
            if text.lower().startswith("<")
            else text[:300]
        )


def raise_for_status(provider: str, model: str, status: int, detail: str) -> None:
    said = f" {provider} said: {detail}" if detail else ""
    if status == 401:
        raise ProviderKeyError(
            f"{provider} did not accept the API key (HTTP 401).{said} "
            "Check it is pasted in full under the right provider on your Krama profile."
        )
    if status == 403:
        raise ProviderKeyError(
            f"{provider} refused the request (HTTP 403).{said} The key may lack access to {model}, or a proxy or "
            "firewall between Krama and the provider is blocking it."
        )
    if status == 402:
        raise ProviderKeyError(f"{provider}: the account has no balance left (HTTP 402). Top it up and try again.")
    if status in (400, 404, 422):
        raise ValueError(f"{provider} refused the request for model {model} (HTTP {status}).{said}")
    raise RuntimeError(f"{provider} API error HTTP {status}.{said}")  # 429 / 5xx: retried by Temporal
