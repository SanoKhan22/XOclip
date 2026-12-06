"""Structured hosted events keyed by job and attempt, without user content."""

import json
import logging
import os

log = logging.getLogger("saas.events")
log.setLevel(logging.INFO)


def configure():
    if not any(getattr(handler, "xoclip_json", False) for handler in log.handlers):
        handler = logging.StreamHandler()
        handler.setFormatter(logging.Formatter("%(message)s"))
        handler.xoclip_json = True
        log.addHandler(handler)
    log.propagate = False


def emit(event, *, job_id, attempt_id, component, level=logging.INFO, **fields):
    entry = {"event": event, "job_id": str(job_id), "attempt_id": str(attempt_id), "component": component,
             "revision": os.getenv("XOCLIP_REVISION", "unknown"), **fields}
    # The visit that caused this work, when there was one. A worker event has no visit and must not
    # invent one, so the key is omitted rather than filled with a placeholder.
    from .api import trace
    visit = trace.request_id()
    if visit:
        entry["request_id"] = visit
    log.log(level, json.dumps(entry, separators=(",", ":")))
