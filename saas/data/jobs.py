"""Transactional records for hosted job admission and cancellation."""

from psycopg.types.json import Jsonb
from .recorded_ai import ACTIVE_MODEL


def lock_admission(conn, workspace_id):
    # Serialize quota checks and new admissions within each workspace.
    conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))", (str(workspace_id),))

def lock_account_usage(conn, user_id):
    conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s, 1))", (str(user_id),))


def by_key(conn, workspace_id, idempotency_key):
    return conn.execute(
        "SELECT * FROM xoclip.jobs WHERE workspace_id = %s AND idempotency_key = %s",
        (workspace_id, idempotency_key),
    ).fetchone()


def ready_source(conn, workspace_id, source_id):
    return conn.execute(
        "SELECT source_seconds FROM xoclip.upload_sessions WHERE workspace_id = %s AND id = %s AND status = 'ready'",
        (workspace_id, source_id),
    ).fetchone()


def active_count(conn, workspace_id):
    return conn.execute(
        """SELECT (
                SELECT count(*) FROM xoclip.jobs WHERE workspace_id = %s AND status IN ('queued', 'running')
            ) + (
                SELECT count(*) FROM xoclip.clip_remakes WHERE workspace_id = %s AND status IN ('queued', 'running')
            ) AS active""",
        (workspace_id, workspace_id),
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


def processing_usage(conn, user_id):
    return conn.execute(
        """WITH day AS (SELECT date_trunc('day', now(), 'UTC') AS starts_at)
        SELECT COALESCE((SELECT sum(source_seconds) FROM xoclip.jobs
                         WHERE created_by = %(account)s AND source_seconds IS NOT NULL
                           AND created_at >= day.starts_at
                           AND created_at < day.starts_at + interval '24 hours'), 0)
             + COALESCE((SELECT sum(seconds) FROM xoclip.remake_usage
                         WHERE account_id = %(account)s AND created_at >= day.starts_at
                           AND created_at < day.starts_at + interval '24 hours'), 0) AS used_seconds,
               day.starts_at + interval '24 hours' AS resets_at
        FROM day""",
        {"account": user_id},
    ).fetchone()


def create(conn, workspace_id, source_id, user_id, idempotency_key, source_seconds=None, *, creator_id=None, clip_options=None, overrides=None):
    return conn.execute(
        f"""WITH new_job AS (
            INSERT INTO xoclip.jobs (workspace_id, source_id, created_by, idempotency_key, source_seconds, creator_id, clip_options, clip_overrides, recorded_ai_model)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, ({ACTIVE_MODEL})) RETURNING *
        ), first_attempt AS (
            INSERT INTO xoclip.job_attempts (job_id, attempt_no)
            SELECT id, 1 FROM new_job RETURNING id
        )
        SELECT new_job.*, first_attempt.id AS attempt_id FROM new_job CROSS JOIN first_attempt""",
        (workspace_id, source_id, user_id, idempotency_key, source_seconds, creator_id, Jsonb(clip_options or {}), Jsonb(overrides or {})),
    ).fetchone()


def for_member(conn, workspace_id, job_id, user_id, *, lock=False, include_deleted=False):
    query = """SELECT jobs.*, uploads.filename,
            -- Needed here too, or `outcome` is always None on the detail endpoint; `jobs.*` does not carry it.
            (SELECT count(*)
             FROM xoclip.clip_artifacts AS c
             JOIN xoclip.job_attempts AS a ON a.id = c.attempt_id
             WHERE a.job_id = jobs.id AND a.status = 'done' AND c.deleted_at IS NULL) AS clip_count,
            CASE WHEN jobs.status = 'queued' AND jobs.cancel_requested_at IS NULL THEN
              (SELECT count(*)
               FROM xoclip.job_attempts AS ahead
               JOIN xoclip.jobs AS ahead_jobs ON ahead_jobs.id = ahead.job_id
               JOIN xoclip.job_attempts AS mine ON mine.job_id = jobs.id
               WHERE ahead.status = 'queued' AND ahead_jobs.status = 'queued'
                 AND ahead_jobs.cancel_requested_at IS NULL
                 AND mine.status = 'queued'
                 AND (ahead.created_at, ahead.id) < (mine.created_at, mine.id))
            END AS queue_place
        FROM xoclip.jobs
        JOIN xoclip.upload_sessions AS uploads ON uploads.id = jobs.source_id AND uploads.workspace_id = jobs.workspace_id
        JOIN xoclip.workspace_members AS members ON members.workspace_id = jobs.workspace_id
        WHERE jobs.workspace_id = %s AND jobs.id = %s AND members.user_id = %s"""
    if not include_deleted:
        query += " AND jobs.deleted_at IS NULL"
    if lock:
        query += " FOR UPDATE OF jobs"
    return conn.execute(query, (workspace_id, job_id, user_id)).fetchone()


JOB_CARD_COLUMNS = """jobs.id, jobs.source_id, jobs.creator_id, jobs.clip_options, uploads.filename,
    jobs.status, jobs.stage, jobs.progress, jobs.created_at, jobs.cancel_requested_at, jobs.stage_times,
    CASE WHEN jobs.status = 'queued' AND jobs.cancel_requested_at IS NULL THEN
      (SELECT count(*)
       FROM xoclip.job_attempts AS ahead
       JOIN xoclip.jobs AS ahead_jobs ON ahead_jobs.id = ahead.job_id
       JOIN xoclip.job_attempts AS mine ON mine.job_id = jobs.id
       WHERE ahead.status = 'queued' AND ahead_jobs.status = 'queued'
         AND ahead_jobs.cancel_requested_at IS NULL
         AND mine.status = 'queued'
         AND (ahead.created_at, ahead.id) < (mine.created_at, mine.id))
    END AS queue_place"""

RECENT_JOB_ROWS = f"""SELECT {JOB_CARD_COLUMNS}, uploads.source_seconds, published.clip_count, published.thumbnail_key,
               (SELECT count(*) FROM xoclip.job_attempts AS attempts WHERE attempts.job_id = jobs.id) AS attempt_count
        FROM xoclip.jobs AS jobs
        JOIN xoclip.workspace_members AS members ON members.workspace_id = jobs.workspace_id
        JOIN xoclip.upload_sessions AS uploads ON uploads.id = jobs.source_id
            AND uploads.workspace_id = jobs.workspace_id
        LEFT JOIN LATERAL (
          SELECT count(*) AS clip_count,
                 (array_agg(c.thumbnail_key ORDER BY c.start_seconds, c.clip_id)
                    FILTER (WHERE c.thumbnail_key IS NOT NULL))[1] AS thumbnail_key
          FROM xoclip.clip_artifacts c JOIN xoclip.job_attempts a ON a.id = c.attempt_id
          -- No `jobs.status = 'done'` guard: a job that failed or was cancelled can still have delivered a
          -- playable clip, and hiding it would report that delivery as a failure (Goals.md G1.4).
          WHERE c.deleted_at IS NULL AND a.job_id = jobs.id AND a.status = 'done'
        ) published ON true"""


def recent_for_member(conn, workspace_id, user_id, *, limit, before=None, creator_id=None):
    return conn.execute(
        f"""{RECENT_JOB_ROWS}
        WHERE jobs.deleted_at IS NULL AND jobs.workspace_id = %s AND members.user_id = %s
          AND (%s::uuid IS NULL OR jobs.creator_id = %s)
          AND (%s::uuid IS NULL OR (jobs.created_at, jobs.id) < (
              SELECT cursor.created_at, cursor.id FROM xoclip.jobs AS cursor
              WHERE cursor.workspace_id = jobs.workspace_id AND cursor.id = %s))
        ORDER BY jobs.created_at DESC, jobs.id DESC LIMIT %s""",
        (workspace_id, user_id, creator_id, creator_id, before, before, limit),
    ).fetchall()


def hide(conn, workspace_id, job_id):
    conn.execute(
        "UPDATE xoclip.jobs SET deleted_at = clock_timestamp() WHERE id = %s AND deleted_at IS NULL",
        (job_id,),
    )
    conn.execute("DELETE FROM xoclip.library_items WHERE workspace_id = %s AND job_id = %s",
                 (workspace_id, job_id))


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


def queue_position(conn, job_id):
    """How many jobs are ahead of this one, or None when it is not waiting.

    A waiting job has a place; a running, finished or cancelled one does not. The ordering is the dispatcher's
    (attempts.created_at, attempts.id), so this number and the dispatch order cannot disagree. Rides the existing
    partial index job_attempts_queued.
    """
    row = conn.execute(
        """WITH mine AS (
               SELECT attempts.created_at, attempts.id
               FROM xoclip.job_attempts AS attempts
               JOIN xoclip.jobs ON jobs.id = attempts.job_id
               WHERE attempts.job_id = %s
                 AND attempts.status = 'queued'
                 AND jobs.status = 'queued'
                 AND jobs.cancel_requested_at IS NULL
           )
           SELECT (SELECT count(*)
                   FROM xoclip.job_attempts AS ahead
                   JOIN xoclip.jobs ON jobs.id = ahead.job_id
                   WHERE ahead.status = 'queued'
                     AND jobs.status = 'queued'
                     AND jobs.cancel_requested_at IS NULL
                     AND (ahead.created_at, ahead.id) < (mine.created_at, mine.id)) AS place
           FROM mine""",
        (job_id,),
    ).fetchone()
    return None if row is None else row["place"]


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
