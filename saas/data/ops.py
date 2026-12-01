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
