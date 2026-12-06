"""Measure request work without logging tokens, identifiers, or query text."""

from contextlib import contextmanager
from contextvars import ContextVar
from time import perf_counter
from uuid import uuid4

from starlette.datastructures import Headers, MutableHeaders

from . import build, trace

_request_metrics: ContextVar[dict[str, float] | None] = ContextVar("api_request_metrics", default=None)


@contextmanager
def measure(name: str):
    phases = _request_metrics.get()
    if phases is None:
        yield
        return
    start = perf_counter()
    try:
        yield
    finally:
        phases[name] = phases.get(name, 0) + (perf_counter() - start) * 1000


class RequestTiming:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        started = perf_counter()
        phases: dict[str, float] = {}
        # A caller may name the request so its own report can quote the same id; an unsafe one is replaced.
        supplied = Headers(scope=scope).get("x-request-id")
        request_id = build.request_id(supplied)
        token = _request_metrics.set(phases)
        id_token = trace.bind(request_id)

        async def send_with_timing(message):
            if message["type"] == "http.response.start":
                phases["api"] = (perf_counter() - started) * 1000
                headers = MutableHeaders(scope=message)
                headers.append("Server-Timing", ", ".join(f"{key};dur={value:.2f}" for key, value in phases.items()))
                headers["X-Request-ID"] = request_id
                # Which build answered. Without this a result cannot be attributed to a deployment, which
                # is the confusion Goals.md G0.1 exists to remove.
                identity = build.identity()
                headers["X-XOclip-Build"] = identity["revision"]
                if "region" in identity:
                    headers["X-XOclip-Region"] = identity["region"]
            await send(message)

        try:
            await self.app(scope, receive, send_with_timing)
        finally:
            trace.release(id_token)
            _request_metrics.reset(token)
