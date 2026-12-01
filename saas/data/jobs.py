"""Transactional records for hosted job admission and cancellation."""


def lock_admission(conn, workspace_id):
    # Serialize quota checks and new admissions within each workspace.
    conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))", (str(workspace_id),))


def by_key(conn, workspace_id, idempotency_key):
    return conn.execute(
        "SELECT * FROM xoclip.jobs WHERE workspace_id = %s AND idempotency_key = %s",
        (workspace_id, idempotency_key),
    ).fetchone()


def ready_source(conn, workspace_id, source_id):
    return conn.execute(
        "SELECT 1 FROM xoclip.upload_sessions WHERE workspace_id = %s AND id = %s AND status = 'ready'",
        (workspace_id, source_id),
    ).fetchone() is not None


def active_count(conn, workspace_id):
    return conn.execute(
        "SELECT count(*) AS active FROM xoclip.jobs WHERE workspace_id = %s AND status IN ('queued', 'running')",
        (workspace_id,),
    ).fetchone()["active"]


def daily_admissions(conn, workspace_id):
    return conn.execute(
        """WITH day AS (SELECT date_trunc('day', now(), 'UTC') AS starts_at)
        SELECT (SELECT count(*) FROM xoclip.jobs
                WHERE workspace_id = %s AND created_at >= day.starts_at
                  AND created_at < day.starts_at + interval '24 hours') AS used,
               greatest(1, ceil(extract(epoch FROM
                    (day.starts_at + interval '24 hours' - clock_timestamp()))))::integer AS retry_after
        FROM day""",
        (workspace_id,),
    ).fetchone()


def create(conn, workspace_id, source_id, user_id, idempotency_key):
    return conn.execute(
        """WITH new_job AS (
            INSERT INTO xoclip.jobs (workspace_id, source_id, created_by, idempotency_key)
            VALUES (%s, %s, %s, %s) RETURNING *
        ), first_attempt AS (
            INSERT INTO xoclip.job_attempts (job_id, attempt_no)
            SELECT id, 1 FROM new_job RETURNING id
        )
        SELECT new_job.*, first_attempt.id AS attempt_id FROM new_job CROSS JOIN first_attempt""",
        (workspace_id, source_id, user_id, idempotency_key),
    ).fetchone()


def for_member(conn, workspace_id, job_id, user_id, *, lock=False):
    query = """SELECT jobs.* FROM xoclip.jobs
        JOIN xoclip.workspace_members AS members ON members.workspace_id = jobs.workspace_id
        WHERE jobs.workspace_id = %s AND jobs.id = %s AND members.user_id = %s"""
    if lock:
        query += " FOR UPDATE OF jobs"
    return conn.execute(query, (workspace_id, job_id, user_id)).fetchone()


def recent_for_member(conn, workspace_id, user_id, *, limit):
    return conn.execute(
        """SELECT jobs.*, uploads.filename
        FROM xoclip.jobs AS jobs
        JOIN xoclip.workspace_members AS members ON members.workspace_id = jobs.workspace_id
        JOIN xoclip.upload_sessions AS uploads ON uploads.id = jobs.source_id
            AND uploads.workspace_id = jobs.workspace_id
        WHERE jobs.workspace_id = %s AND members.user_id = %s
        ORDER BY jobs.created_at DESC, jobs.id DESC LIMIT %s""",
        (workspace_id, user_id, limit),
    ).fetchall()


def request_cancel(conn, job_id, *, queued):
    if queued:
        conn.execute(
            "UPDATE xoclip.job_attempts SET status = 'cancelled' WHERE job_id = %s AND status = 'queued'",
            (job_id,),
        )
        return conn.execute(
            """UPDATE xoclip.jobs SET status = 'cancelled', stage = 'Cancelled', cancel_requested_at = now()
            WHERE id = %s RETURNING *""",
            (job_id,),
        ).fetchone()
    return conn.execute(
        "UPDATE xoclip.jobs SET cancel_requested_at = now() WHERE id = %s RETURNING *",
        (job_id,),
    ).fetchone()


def pending_attempts(conn, *, limit):
    """List dispatchable records. The worker must claim an attempt before processing."""
    return conn.execute(
        """SELECT attempts.id AS attempt_id, attempts.job_id
        FROM xoclip.job_attempts AS attempts
        JOIN xoclip.jobs ON jobs.id = attempts.job_id
        WHERE attempts.status = 'queued' AND jobs.status = 'queued' AND jobs.cancel_requested_at IS NULL
        ORDER BY attempts.created_at, attempts.id LIMIT %s""",
        (limit,),
    ).fetchall()
