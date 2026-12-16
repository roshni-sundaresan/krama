"""Heartbeats from inside a model call, so Temporal knows the call is alive and a pause (cancellation) stops it.

Activities run in worker threads; outside an activity (tests, scripts) these are no-ops.
"""

from __future__ import annotations

import contextlib
import contextvars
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


@contextlib.contextmanager
def beating(every: float = 15.0):
    """Heartbeats from a background thread while a model call is in flight.

    A model can stay silent for minutes (thinking before its first token, or a gateway that sends no keep-alive
    lines), and tick() only runs when a line arrives. Without this the activity would time out as "Heartbeat
    timeout" although the call is healthy. Outside an activity it does nothing.
    """
    stop = threading.Event()
    thread = None
    try:
        from temporalio import activity

        if activity.in_activity():
            ctx = contextvars.copy_context()

            def run() -> None:
                while not stop.wait(every):
                    try:
                        ctx.run(activity.heartbeat)
                    except Exception:  # noqa: BLE001 - heartbeating must never break a model call
                        return

            thread = threading.Thread(target=run, name="krama-heartbeat", daemon=True)
            thread.start()
    except Exception:  # noqa: BLE001
        thread = None
    try:
        yield
    finally:
        stop.set()
        if thread is not None:
            thread.join(timeout=1.0)
