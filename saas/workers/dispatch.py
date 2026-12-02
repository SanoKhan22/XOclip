"""Recover and dispatch recorded attempts independently of the cloud runtime."""

import logging

from saas.data import attempts, workspaces
from saas.events import emit


def _send(database_url, spawn, reservation, component):
    job_id, attempt_id = reservation["job_id"], reservation["attempt_id"]
    fields = {"job_id": job_id, "attempt_id": attempt_id, "component": component}
    try:
        spawn(job_id, attempt_id)
    except Exception as exc:
        emit("job.dispatch_failed", **fields, error_code=type(exc).__name__, level=logging.WARNING)
        return False

    emit("job.dispatched", **fields)
    try:
        with workspaces.open_database(database_url) as conn:
            attempts.acknowledge_dispatch(conn, reservation)
    except Exception as exc:
        # The provider accepted the call. A failed write must not interrupt the batch.
        emit("job.dispatch_ack_failed", **fields, error_code=type(exc).__name__, level=logging.WARNING)
    return True


def dispatch_recorded(database_url, spawn, job_id, attempt_id):
    with workspaces.open_database(database_url) as conn:
        reservations = attempts.reserve_dispatch(conn, limit=1, attempt_id=attempt_id)
        if not reservations:
            return False
        reservation, = reservations
        if reservation["job_id"] != job_id:
            raise ValueError("Attempt does not belong to this job")
    return _send(database_url, spawn, reservation, "api")


def recover_recorded(database_url, spawn):
    with workspaces.open_database(database_url) as conn:
        conn.execute("SET LOCAL lock_timeout = '5s'")
        conn.execute("SET LOCAL statement_timeout = '10s'")
        recovered = attempts.recover_expired(conn, limit=20)
        batch = attempts.reserve_dispatch(conn, limit=2)
    dispatched = sum(_send(database_url, spawn, reservation, "dispatcher") for reservation in batch)
    return {"recovered": recovered, "dispatched": dispatched}
