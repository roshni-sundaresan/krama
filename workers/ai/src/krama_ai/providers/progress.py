"""Heartbeats from inside a model call, so Temporal knows the call is alive and a pause (cancellation) stops it.

Activities run in worker threads; outside an activity (tests, scripts) these are no-ops.
"""

from __future__ import annotations

import threading
import time

_state = threading.local()  # one timer per worker thread (each runs one activity)


class Paused(Exception):
    """The person paused drafting; the model call stops and its partial answer is dropped."""


def tick(every: float = 10.0) -> None:
    now = time.monotonic()
    if now - getattr(_state, "at", 0.0) < every:
        return
    _state.at = now
    try:
        from temporalio import activity

        if not activity.in_activity():
            return
        activity.heartbeat()
        if activity.is_cancelled():
            raise Paused("Drafting was paused")
    except Paused:
        raise
    except Exception:  # noqa: BLE001 - heartbeating must never break a model call
        return
