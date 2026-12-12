"""Durable edit requests for hosted published clips."""

from psycopg.types.json import Jsonb
from .attempts import LeaseLost


def by_key(conn, workspace_id, user_id, key):
    return conn.execute(
        """SELECT id, attempt_id, clip_id, status, created_at, edit
           FROM xoclip.clip_remakes WHERE workspace_id = %s AND created_by = %s AND idempotency_key = %s""",
        (workspace_id, user_id, key),
    ).fetchone()


def by_document(conn, workspace_id, attempt_id, clip_id, edit, edit_revision=None):
    """An existing remake that already renders this exact edit (G3.3.3).

    Compared with `edit = %s::jsonb`, and that comparison is *semantic*: `jsonb` normalises key order and whitespace on
    the way in, so two payloads that mean the same thing are equal here even when their JSON text is not. That is what
    makes this a digest lookup without a digest column - hashing the text would call `{"a":1,"b":2}` and `{"b":2,"a":1}`
    different renders of the same edit.

    BUT `edit` is only the FLAT payload (`start`, `end`, `style`, `layout`). It does not carry the caption document, the
    geometry or the audio, because the render reads those from `clip_edits` by revision. So comparing `edit` alone
    returned a render made from a DIFFERENT document whenever the change was one of those: hide a word, press Export, and
    the old file came back untouched - which is the owner's report that caption edits never reach the export.

    The revision is therefore part of the identity. `edit_revision = 0` means "nothing saved yet", the same convention the
    submit handler uses, and it matches rows created before the column existed (NULL) so an old remake is still
    recognised as a duplicate of a clip that has never been saved.

    Only a finished or in-flight remake counts. A failed one is left out on purpose: the creator pressing Export again
    after a failure means "try this again", not "show me the same error".
    """
    return conn.execute(
        """SELECT id, attempt_id, clip_id, status, created_at, failure_reason
           FROM xoclip.clip_remakes
           WHERE workspace_id = %s AND attempt_id = %s AND clip_id = %s
             AND status <> 'failed' AND edit = %s::jsonb
             AND COALESCE(edit_revision, 0) = %s
           ORDER BY created_at DESC LIMIT 1""",
        (workspace_id, attempt_id, clip_id, Jsonb(edit), edit_revision or 0),
    ).fetchone()


def history_for_clip(conn, workspace_id, attempt_id, clip_id, limit=50):
    """Every export of this clip, newest first (G3.3.4).

    `active_revision` answers "is one running", which is what the editor polls. This answers "what has been made", which
    is what makes an older export reachable at all - without it a clip keeps only whatever the last render produced, and a
    creator who exported a version they preferred has no way back to it.
    """
    return conn.execute(
        """SELECT id, clip_id, status, created_at, edit_revision
           FROM xoclip.clip_remakes
           WHERE workspace_id = %s AND attempt_id = %s AND clip_id = %s
           ORDER BY created_at DESC LIMIT %s""",
        (workspace_id, attempt_id, clip_id, limit),
    ).fetchall()


def for_clip(conn, workspace_id, attempt_id, clip_id, remake_id):
    return conn.execute(
        """SELECT id, clip_id, status, created_at, failure_reason FROM xoclip.clip_remakes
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


def create(conn, workspace_id, attempt_id, clip_id, user_id, key, edit, edit_revision=None):
    """Queue a render. `edit_revision` pins which clip_edits revision is rendered, so a save in another tab between the
    request and the claim cannot change what comes out."""
    return conn.execute(
        """INSERT INTO xoclip.clip_remakes
               (workspace_id, attempt_id, clip_id, created_by, idempotency_key, edit, edit_revision)
           VALUES (%s, %s, %s, %s, %s, %s, %s) RETURNING id, clip_id, status, created_at""",
        (workspace_id, attempt_id, clip_id, user_id, key, Jsonb(edit), edit_revision),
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
                     -- The pinned revision when there is one, else head for rows created before the column existed.
                     -- Rendering head here was the bug: the request was pinned but the render was not.
                     (SELECT e.document FROM xoclip.clip_edits e
                       WHERE e.workspace_id = r.workspace_id AND e.attempt_id = r.attempt_id
                         AND e.clip_id = r.clip_id
                         AND (r.edit_revision IS NULL OR e.revision = r.edit_revision)
                       ORDER BY e.revision DESC LIMIT 1) AS edit_document,
                     r.edit_revision AS edit_revision,
                     -- The transcript the document's word ids refer to. `captions.hidden` names ids like 'w58', so the
                     -- renderer MUST caption from these words: re-transcribing invents new ids and the hidden words come
                     -- back. Null is legitimate (a clip whose transcript was never published) and the worker then
                     -- falls back to transcribing, which is the old behaviour.
                     (SELECT to_jsonb(t) FROM xoclip.recorded_transcripts t
                       WHERE t.attempt_id = r.attempt_id) AS transcript""",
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


def finish(conn, claim, artifact=None, reason=None):
    """Mark a remake done (with its artifact) or failed (with the reason it failed).

    `reason` is stored so the creator can be told what went wrong. It was previously written only to the worker event
    stream, so the editor could say no more than "The export failed" - and it suggested shortening the clip even when the
    clip was not the problem. The bound matches the event field: a rendering library can produce a very long message, and
    a failure row is not the place for a novel.
    """
    status = "failed" if artifact is None else "done"
    detail = (reason or "").strip()[:400] or None
    _change_live(conn, claim, "status = %s, lease_token = NULL, lease_expires_at = NULL, failure_reason = %s",
                 (status, detail if status == "failed" else None))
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
