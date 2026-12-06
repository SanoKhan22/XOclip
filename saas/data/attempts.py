"""Atomic claims and lease-guarded worker updates."""

from dataclasses import dataclass
from uuid import UUID, uuid4

from psycopg.types.json import Jsonb

from . import stages
from . import artifacts as clip_artifacts
from . import transcripts


class LeaseLost(Exception):
    """The attempt no longer owns the job."""


class CancellationRequested(Exception):
    """The workspace asked the worker to stop."""


@dataclass(frozen=True)
class Claim:
    job_id: UUID
    attempt_id: UUID
    token: UUID
    workspace_id: UUID
    key: str
    etag: str
    size: int
    filename: str
    clip_options: dict
    recorded_ai_model: str | None = None


def _lock_job(conn, job_id):
    return conn.execute(
        "SELECT * FROM xoclip.jobs WHERE id = %s FOR UPDATE", (job_id,),
    ).fetchone()


def claim(conn, job_id, attempt_id, *, lease_seconds):
    job = _lock_job(conn, job_id)
    if job is None or job["status"] != "queued" or job["cancel_requested_at"] is not None:
        return None
    source = conn.execute(
        """SELECT object_key, object_etag, size_bytes, filename
        FROM xoclip.upload_sessions WHERE workspace_id = %s AND id = %s AND status = 'ready'""",
        (job["workspace_id"], job["source_id"]),
    ).fetchone()
    if source is None:
        return None
    token = uuid4()
    changed = conn.execute(
        """UPDATE xoclip.job_attempts SET status = 'running', lease_token = %s,
        lease_expires_at = clock_timestamp() + make_interval(secs => %s)
        WHERE id = %s AND job_id = %s AND status = 'queued'""",
        (token, lease_seconds, attempt_id, job_id),
    )
    if changed.rowcount != 1:
        return None
    conn.execute(
        "UPDATE xoclip.jobs SET status = 'running', stage = 'Preparing source' WHERE id = %s", (job_id,),
    )
    return Claim(job_id, attempt_id, token, job["workspace_id"], source["object_key"],
                 source["object_etag"], source["size_bytes"], source["filename"], job["clip_options"], job["recorded_ai_model"])


_LIVE = """WHERE id = %s AND job_id = %s AND lease_token = %s
    AND status = 'running' AND lease_expires_at > clock_timestamp()"""


def _lock_running(conn, claim):
    job = _lock_job(conn, claim.job_id)
    if job is None or job["status"] != "running":
        raise LeaseLost
    return job


def _change_live_attempt(conn, claim, assignments, params=()):
    changed = conn.execute(f"UPDATE xoclip.job_attempts SET {assignments} {_LIVE}",
                           (*params, claim.attempt_id, claim.job_id, claim.token))
    if changed.rowcount != 1:
        raise LeaseLost


def heartbeat(conn, claim, *, lease_seconds):
    job = _lock_running(conn, claim)
    if job["cancel_requested_at"] is not None:
        raise CancellationRequested
    _change_live_attempt(conn, claim, "lease_expires_at = clock_timestamp() + make_interval(secs => %s)",
                         (lease_seconds,))


def checkpoint(conn, claim, stage, progress, summary):
    job = _lock_running(conn, claim)
    if job["cancel_requested_at"] is not None:
        raise CancellationRequested
    _change_live_attempt(conn, claim, "checkpoint = %s", (Jsonb(summary),))
    # The first time each stage is seen, kept on the job so a client can show where the time went rather than
    # only where it is now (Goals.md G1.4). Written in the same statement that moves the stage, so the two
    # cannot disagree; a repeat of a stage that has already started does not move its timestamp.
    conn.execute(
        """UPDATE xoclip.jobs
           SET stage = %s,
               progress = GREATEST(progress, %s),
               stage_times = CASE
                   WHEN stage_times -> %s::text IS NOT NULL THEN stage_times
                   ELSE COALESCE(stage_times, '{}'::jsonb)
                        || jsonb_build_object(%s::text, extract(epoch FROM now()))
               END
           WHERE id = %s""",
        (stage, progress, stages.classify(stage).value, stages.classify(stage).value, claim.job_id),
    )


def finish(conn, claim, status, stage, *, artifacts=(), transcript=None):
    job = _lock_running(conn, claim)
    if job["cancel_requested_at"] is not None:
        status, stage = "cancelled", "Cancelled"
    _change_live_attempt(conn, claim, "status = %s, lease_token = NULL, lease_expires_at = NULL", (status,))
    # Clips already rendered are published whatever the terminal status. A job that produced two usable
    # clips and then failed during delivery delivered something, and discarding it charges the creator for
    # work they could have used (Goals.md G1.4 "partial output"). The job status still says `failed` or
    # `cancelled`; `outcome()` reads the clip count to report `partial`.
    if artifacts:
        clip_artifacts.publish(conn, claim.attempt_id, artifacts)
    # A transcript is only useful alongside a finished selection, so it keeps the old rule.
    if transcript is not None and status == "done":
        transcripts.publish(conn, claim.attempt_id, transcript)
    conn.execute(
        """UPDATE xoclip.jobs SET status = %s, stage = %s,
        progress = CASE WHEN %s = 'done' THEN 1 ELSE progress END WHERE id = %s""",
        (status, stage, status, claim.job_id),
    )
    return status


def recover_expired(conn, *, limit):
    rows = conn.execute(
        """SELECT attempts.id, attempts.attempt_no, jobs.id AS job_id, jobs.cancel_requested_at
        FROM xoclip.job_attempts AS attempts
        JOIN xoclip.jobs AS jobs ON jobs.id = attempts.job_id
        WHERE jobs.status = 'running' AND attempts.status = 'running'
          AND (attempts.lease_expires_at IS NULL OR attempts.lease_expires_at <= clock_timestamp())
        ORDER BY attempts.lease_expires_at NULLS FIRST, attempts.id
        LIMIT %s FOR UPDATE OF jobs SKIP LOCKED""", (limit,),
    ).fetchall()
    recovered = 0
    for row in rows:
        cancelled = row["cancel_requested_at"] is not None
        expired = conn.execute(
            """UPDATE xoclip.job_attempts SET status = %s, lease_token = NULL, lease_expires_at = NULL
            WHERE id = %s AND status = 'running'
              AND (lease_expires_at IS NULL OR lease_expires_at <= clock_timestamp())""",
            ("cancelled" if cancelled else "failed", row["id"]),
        )
        if expired.rowcount != 1:
            continue
        if cancelled:
            status, stage = "cancelled", "Cancelled"
        elif row["attempt_no"] >= 3:
            status, stage = "failed", "Worker timed out"
        else:
            status, stage = "queued", "Waiting for a new worker"
            conn.execute(
                "INSERT INTO xoclip.job_attempts (job_id, attempt_no) VALUES (%s, %s)",
                (row["job_id"], row["attempt_no"] + 1),
            )
        conn.execute(
            """UPDATE xoclip.jobs SET status = %s, stage = %s,
            progress = CASE WHEN %s = 'queued' THEN 0 ELSE progress END WHERE id = %s""",
            (status, stage, status, row["job_id"]),
        )
        recovered += 1
    return recovered


def reserve_dispatch(conn, *, limit, attempt_id=None):
    """Temporarily reserve queued attempts before calling the external dispatcher."""
    return conn.execute(
        """WITH due AS (
            SELECT a.id
            FROM xoclip.job_attempts a JOIN xoclip.jobs j ON j.id = a.job_id
            WHERE a.status = 'queued' AND a.dispatch_after <= now()
                AND j.status = 'queued' AND j.cancel_requested_at IS NULL
                AND (%s::uuid IS NULL OR a.id = %s)
            ORDER BY a.dispatch_after, a.created_at, a.id
            LIMIT %s FOR UPDATE OF a SKIP LOCKED
        )
        UPDATE xoclip.job_attempts a
        SET dispatch_after = now() + interval '2 minutes'
        FROM due WHERE a.id = due.id
        RETURNING a.id AS attempt_id, a.job_id, a.dispatch_after""",
        (attempt_id, attempt_id, limit),
    ).fetchall()


def acknowledge_dispatch(conn, reservation):
    # A running worker or a newer reservation wins over a late acknowledgement.
    conn.execute(
        """UPDATE xoclip.job_attempts SET dispatch_after = now() + interval '30 minutes'
        WHERE id = %(attempt_id)s AND status = 'queued' AND dispatch_after = %(dispatch_after)s""",
        reservation,
    )
