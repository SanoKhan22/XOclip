"""Durable edit requests for hosted published clips."""

from psycopg.types.json import Jsonb
from .attempts import LeaseLost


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


def active_for_job(conn, job_id):
    return conn.execute(
        """SELECT EXISTS (
               SELECT 1 FROM xoclip.clip_remakes r
               JOIN xoclip.job_attempts a ON a.id = r.attempt_id
               WHERE a.job_id = %s AND r.status IN ('queued', 'running')
           ) AS active""", (job_id,),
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


def reserve_usage(conn, revision, user_id, seconds):
    conn.execute(
        """INSERT INTO xoclip.remake_usage (remake_id, account_id, seconds, created_at)
           VALUES (%s, %s, %s, %s)""",
        (revision["id"], user_id, seconds, revision["created_at"]),
    )


def claim(conn, remake_id, *, lease_seconds):
    return conn.execute(
        """UPDATE xoclip.clip_remakes AS r
           SET status = 'running', render_attempts = r.render_attempts + 1,
               lease_token = gen_random_uuid(), lease_expires_at = clock_timestamp() + make_interval(secs => %s)
           FROM xoclip.job_attempts AS a
           JOIN xoclip.jobs AS j ON j.id = a.job_id
           JOIN xoclip.upload_sessions AS u ON u.workspace_id = j.workspace_id AND u.id = j.source_id
           JOIN xoclip.clip_artifacts AS c ON c.attempt_id = a.id
           WHERE r.id = %s AND r.status = 'queued' AND a.id = r.attempt_id AND c.clip_id = r.clip_id
             AND j.workspace_id = r.workspace_id AND j.status = 'done' AND a.status = 'done'
           RETURNING r.*, j.id AS job_id, u.status AS source_status, u.object_key AS source_key,
                     u.object_etag AS source_etag, u.size_bytes AS source_size, to_jsonb(c) AS original,
                     -- The saved edit document, so the export renders what the creator actually hid and retyped
                     -- rather than the flat start/end/style/layout the remake request carried. Null is legitimate:
                     -- an account that never opened the editor has no document, and the flat edit is then the truth.
                     (SELECT e.document FROM xoclip.clip_edits e
                       WHERE e.workspace_id = r.workspace_id AND e.attempt_id = r.attempt_id
                         AND e.clip_id = r.clip_id
                       ORDER BY e.revision DESC LIMIT 1) AS edit_document""",
        (lease_seconds, remake_id),
    ).fetchone()


def _change_live(conn, claim, assignments, params=()):
    changed = conn.execute(
        f"""UPDATE xoclip.clip_remakes SET {assignments}
            WHERE id = %s AND status = 'running' AND lease_token = %s AND lease_expires_at > clock_timestamp()""",
        (*params, claim["id"], claim["lease_token"]),
    )
    if changed.rowcount != 1:
        raise LeaseLost


def heartbeat(conn, claim, *, lease_seconds):
    _change_live(conn, claim, "lease_expires_at = clock_timestamp() + make_interval(secs => %s)", (lease_seconds,))


def finish(conn, claim, artifact=None):
    status = "failed" if artifact is None else "done"
    _change_live(conn, claim, "status = %s, lease_token = NULL, lease_expires_at = NULL", (status,))
    if artifact is not None:
        conn.execute(
            """UPDATE xoclip.clip_artifacts SET object_key = %(key)s, object_etag = %(etag)s,
                 size_bytes = %(size)s, thumbnail_key = %(thumbnail)s, start_seconds = %(start)s,
                 end_seconds = %(end)s, title = %(title)s, description = %(description)s, hook = %(hook)s,
                 style = %(style)s, layout = %(layout)s, captions = %(captions)s
               WHERE attempt_id = %(attempt_id)s AND clip_id = %(clip_id)s""",
            {**artifact, "attempt_id": claim["attempt_id"], "clip_id": claim["clip_id"]},
        )
    return status


def recover_expired(conn, *, limit):
    return conn.execute(
        """WITH expired AS (
               SELECT id FROM xoclip.clip_remakes
               WHERE status = 'running' AND lease_expires_at <= clock_timestamp()
               ORDER BY lease_expires_at, id LIMIT %s FOR UPDATE SKIP LOCKED
           )
           UPDATE xoclip.clip_remakes r
           SET status = CASE WHEN r.render_attempts >= 3 THEN 'failed' ELSE 'queued' END,
               lease_token = NULL, lease_expires_at = NULL
           FROM expired WHERE r.id = expired.id""",
        (limit,),
    ).rowcount


def pending(conn, *, limit):
    return conn.execute(
        """SELECT r.id, r.attempt_id, a.job_id FROM xoclip.clip_remakes r
           JOIN xoclip.job_attempts a ON a.id = r.attempt_id
           WHERE r.status = 'queued' ORDER BY r.created_at, r.id LIMIT %s""",
        (limit,),
    ).fetchall()


def active_revision(conn, workspace_id, attempt_id, clip_id):
    return conn.execute(
        """SELECT id, clip_id, status, created_at FROM xoclip.clip_remakes
           WHERE workspace_id = %s AND attempt_id = %s AND clip_id = %s AND status IN ('queued', 'running')""",
        (workspace_id, attempt_id, clip_id),
    ).fetchone()
