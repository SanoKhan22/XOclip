"""Build one queued proxy (Goals.md G3.1.2).

Mirrors `remake_runner`: claim a row, stage the source, encode, publish, record the outcome. The difference is that this is
on-demand and cheap, so it must never block a render lane and must always leave the row in a state that says what happened.
"""

from __future__ import annotations

import logging
import tempfile
from pathlib import Path
from uuid import UUID

from saas.events import configure, emit
from saas.data import proxies as proxy_rows
from saas.data import workspaces
from saas.workers.proxy import build_proxy

LEASE_SECONDS = 900


def run_proxy(database_url, store, workspace_id, proxy_key) -> str:
    configure()

    def transaction(operation, *args, **kwargs):
        with workspaces.open_database(database_url) as conn:
            conn.execute("SET LOCAL lock_timeout = '5s'")
            conn.execute("SET LOCAL statement_timeout = '10s'")
            return operation(conn, *args, **kwargs)

    existing = transaction(proxy_rows.status, workspace_id, proxy_key)
    if existing is None:
        return "skipped"
    if existing["status"] == "ready":
        # Another request won the race and already built it. Not an error: this is the cache working.
        return "cached"

    # Claimed by key, not "any queued row": a worker spawned for one proxy must build that proxy.
    claim = transaction(proxy_rows.claim, workspace_id=workspace_id, proxy_key=proxy_key)
    if claim is None:
        return "skipped"

    def event(name, **fields):
        emit(name, job_id=None, attempt_id=claim["attempt_id"], component="worker",
             clip_id=claim["clip_id"], proxy_key=claim["proxy_key"], **fields)

    source_row = transaction(proxy_rows.claim_source, claim["workspace_id"], claim["attempt_id"])
    if source_row is None:
        transaction(proxy_rows.fail, claim["workspace_id"], claim["proxy_key"], "SourceUnavailable")
        return "failed"

    scratch = Path(tempfile.mkdtemp())
    try:
        source = scratch / "source.mp4"
        store.stage(source_row["source_key"], source_row["source_etag"], source_row["source_size"],
                    source, lambda: None)
        event("proxy.source_staged", size_bytes=source_row["source_size"])
        outcome = build_proxy(store, claim["proxy_key"], str(source), claim["start_us"], claim["end_us"], scratch)
        size = store.head_object_size(claim["proxy_key"]) or 0
        transaction(proxy_rows.complete, claim["workspace_id"], claim["proxy_key"], size)
        event("proxy.ready", outcome=outcome.value, size_bytes=size)
        return outcome.value
    except Exception as error:
        code = type(error).__name__
        transaction(proxy_rows.fail, claim["workspace_id"], claim["proxy_key"], code)
        event("proxy.failed", error_code=code, level=logging.WARNING)
        return "failed"
