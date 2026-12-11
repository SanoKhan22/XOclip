"""Store workspace-scoped upload sessions in PostgreSQL."""

from psycopg.types.json import Jsonb


def create(conn, upload_id, workspace_id, user_id, filename, size, key, multipart_id):
    return conn.execute(
        """INSERT INTO xoclip.upload_sessions
        (id, workspace_id, created_by, filename, size_bytes, object_key, multipart_id)
        VALUES (%s, %s, %s, %s, %s, %s, %s) RETURNING *""",
        (upload_id, workspace_id, user_id, filename, size, key, multipart_id),
    ).fetchone()


def create_acquiring(conn, source_id, workspace_id, user_id, filename, source_ref, source_seconds,
                     *, start_seconds=None, end_seconds=None, recording_seconds=None,
                     source_kind="twitch_vod"):
    """A source that a worker will fetch, rather than one a browser sends.

    Same table and the same `ready` shape as an upload once it lands, so admission keeps a single path
    (Goals.md G1.3). No multipart id and no size yet: neither is known until the download finishes.
    """
    return conn.execute(
        """INSERT INTO xoclip.upload_sessions
        (id, workspace_id, created_by, filename, size_bytes, object_key, multipart_id, status,
         source_kind, source_ref, source_seconds, source_start_seconds, source_end_seconds,
         source_recording_seconds)
        VALUES (%s, %s, %s, %s, 0, %s, NULL, 'pending', %s, %s, %s, %s, %s, %s) RETURNING *""",
        (source_id, workspace_id, user_id, filename, str(source_id), source_kind, source_ref, source_seconds,
         start_seconds, end_seconds, recording_seconds),
    ).fetchone()


def acquiring_for(conn, workspace_id, source_ref):
    """The most recent source for this recording, whatever became of it.

    A `rejected` row is included deliberately: the status surface has to report a failure rather than "empty", or
    the dashboard offers a first submit where it should offer a retry. The submission endpoint uses
    `acquiring_active_for` instead, which does exclude rejected rows so a retry can proceed.
    """
    return conn.execute(
        """SELECT * FROM xoclip.upload_sessions
        WHERE workspace_id = %s AND source_ref = %s
        ORDER BY created_at DESC LIMIT 1""",
        (workspace_id, source_ref),
    ).fetchone()


def acquiring_active_for(conn, workspace_id, source_ref, source_kind="twitch_vod",
                          start_seconds=None, end_seconds=None):
    """A source that is still coming or already here, for **this window**, so a double click fetches once.

    Scoped to the kind as well as the reference. References are not globally unique across services, so matching on
    the reference alone could return a Twitch source for a Drive id and run the wrong downloader.

    Scoped to the window too, and that was a real defect: an imported source stores only the stretch it downloaded,
    so reusing it for a different range silently clips the wrong part of the recording. Measured live - importing
    10-12 min and then asking for 0-20 min returned the 10-12 min source, and the job clipped that instead.
    Excludes `rejected` so the creator can retry a failed acquisition.
    """
    return conn.execute(
        """SELECT * FROM xoclip.upload_sessions
        WHERE workspace_id = %s AND source_ref = %s AND source_kind = %s
          AND source_start_seconds IS NOT DISTINCT FROM %s
          AND source_end_seconds IS NOT DISTINCT FROM %s
          AND status IN ('pending', 'ready')""",
        (workspace_id, source_ref, source_kind, start_seconds, end_seconds),
    ).fetchone()


def for_member(conn, workspace_id, upload_id, user_id, *, lock=False):
    query = """SELECT uploads.*
        FROM xoclip.upload_sessions AS uploads
        JOIN xoclip.workspace_members AS members ON members.workspace_id = uploads.workspace_id
        WHERE uploads.workspace_id = %s AND uploads.id = %s AND members.user_id = %s"""
    if lock:
        query += " FOR UPDATE OF uploads"
    return conn.execute(query, (workspace_id, upload_id, user_id)).fetchone()


def finish(conn, upload_id, status, etag=None, source_seconds=None, media_facts=None):
    """Settle an upload.

    `media_facts` is the rotation/frame-rate/VFR record (G3.1.1). It is written with COALESCE so a settle path that did not
    probe does not blank facts an earlier probe already stored - "not measured now" must not erase "measured before".
    """
    return conn.execute(
        """UPDATE xoclip.upload_sessions
              SET status = %s, object_etag = %s, source_seconds = %s,
                  media_facts = COALESCE(%s, media_facts)
            WHERE id = %s RETURNING *""",
        (status, etag, source_seconds, Jsonb(media_facts) if media_facts is not None else None, upload_id),
    ).fetchone()
