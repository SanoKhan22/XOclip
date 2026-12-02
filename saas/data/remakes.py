"""Durable edit requests for hosted published clips."""

from psycopg.types.json import Jsonb


def by_key(conn, workspace_id, user_id, key):
    return conn.execute(
        """SELECT id, attempt_id, clip_id, status, created_at, edit
           FROM xoclip.clip_remakes WHERE workspace_id = %s AND created_by = %s AND idempotency_key = %s""",
        (workspace_id, user_id, key),
    ).fetchone()


def for_clip(conn, workspace_id, attempt_id, clip_id, remake_id):
    return conn.execute(
        """SELECT id, clip_id, status, created_at FROM xoclip.clip_remakes
           WHERE workspace_id = %s AND attempt_id = %s AND clip_id = %s AND id = %s""",
        (workspace_id, attempt_id, clip_id, remake_id),
    ).fetchone()


def active_for_clip(conn, attempt_id, clip_id):
    return conn.execute(
        """SELECT EXISTS (
               SELECT 1 FROM xoclip.clip_remakes WHERE attempt_id = %s AND clip_id = %s
               AND status IN ('queued', 'running')
           ) AS active""",
        (attempt_id, clip_id),
    ).fetchone()["active"]


def daily_admissions(conn, workspace_id):
    return conn.execute(
        """WITH day AS (SELECT date_trunc('day', now(), 'UTC') AS starts_at)
        SELECT (SELECT count(*) FROM xoclip.clip_remakes
                WHERE workspace_id = %s AND created_at >= day.starts_at
                  AND created_at < day.starts_at + interval '24 hours') AS used,
               greatest(1, ceil(extract(epoch FROM
                    (day.starts_at + interval '24 hours' - clock_timestamp()))))::integer AS retry_after
        FROM day""",
        (workspace_id,),
    ).fetchone()


def create(conn, workspace_id, attempt_id, clip_id, user_id, key, edit):
    return conn.execute(
        """INSERT INTO xoclip.clip_remakes (workspace_id, attempt_id, clip_id, created_by, idempotency_key, edit)
           VALUES (%s, %s, %s, %s, %s, %s) RETURNING id, clip_id, status, created_at""",
        (workspace_id, attempt_id, clip_id, user_id, key, Jsonb(edit)),
    ).fetchone()
