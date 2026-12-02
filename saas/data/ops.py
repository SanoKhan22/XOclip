"""Shared admission control and operator-only job readback."""

def admission(conn, *, lock=False):
    query = "SELECT paused, updated_at FROM xoclip.hosted_admission WHERE id"
    if lock:
        query += " FOR SHARE"
    return conn.execute(query).fetchone()


def set_admission(conn, paused, operator_id):
    return conn.execute(
        """UPDATE xoclip.hosted_admission SET paused = %s, updated_at = clock_timestamp(), updated_by = %s
        WHERE id RETURNING paused, updated_at""",
        (paused, operator_id),
    ).fetchone()


def inspect_job(conn, job_id):
    job = conn.execute(
        "SELECT id, status, stage, progress, created_at FROM xoclip.jobs WHERE id = %s",
        (job_id,),
    ).fetchone()
    if job is None:
        return None
    attempts = conn.execute(
        """SELECT id, attempt_no, status, lease_expires_at
        FROM xoclip.job_attempts WHERE job_id = %s ORDER BY attempt_no""",
        (job_id,),
    ).fetchall()
    return {**job, "attempts": attempts}


def recorded_queue(conn):
    counts = conn.execute(
        """SELECT count(*) FILTER (WHERE status = 'queued') AS queued,
                  count(*) FILTER (WHERE status = 'running') AS running,
                  floor(extract(epoch FROM now() - min(created_at)
                        FILTER (WHERE status = 'queued')))::bigint AS oldest_queued_seconds
        FROM xoclip.jobs
        WHERE status IN ('queued', 'running') AND deleted_at IS NULL"""
    ).fetchone()
    failures = conn.execute(
        """SELECT j.id AS job_id, attempt.id AS attempt_id, j.stage,
                  CASE j.stage
                      WHEN 'Source could not be prepared' THEN 'source'
                      WHEN 'Render failed' THEN 'render'
                      WHEN 'Could not save clips' THEN 'delivery'
                      WHEN 'Worker timed out' THEN 'worker_timeout'
                  END AS category
        FROM xoclip.jobs j
        LEFT JOIN LATERAL (
            SELECT id FROM xoclip.job_attempts WHERE job_id = j.id
            ORDER BY attempt_no DESC LIMIT 1
        ) attempt ON true
        WHERE j.status = 'failed' AND j.deleted_at IS NULL
          AND j.created_at >= now() - interval '24 hours'
        ORDER BY j.created_at DESC, j.id DESC
        LIMIT 10"""
    ).fetchall()
    return {**counts, "failures": failures}
