"""Private references to word-level transcripts from completed recorded attempts."""

MAX_BYTES = 16 * 1024 * 1024


def publish(conn, attempt_id, artifact):
    conn.execute(
        """INSERT INTO xoclip.recorded_transcripts
           (attempt_id, object_key, object_etag, size_bytes, word_count, model, language, coverage_start, coverage_end)
           VALUES (%(attempt_id)s, %(key)s, %(etag)s, %(size)s, %(word_count)s, %(model)s, %(language)s,
                   %(coverage_start)s, %(coverage_end)s)""",
        artifact | {"attempt_id": attempt_id},
    )


def for_member(conn, workspace_id, job_id, user_id):
    return conn.execute(
        """SELECT t.*, uploads.object_key AS source_key
           FROM xoclip.recorded_transcripts AS t
           JOIN xoclip.job_attempts AS a ON a.id = t.attempt_id AND a.status = 'done'
           JOIN xoclip.jobs AS j ON j.id = a.job_id AND j.deleted_at IS NULL AND j.status = 'done'
           JOIN xoclip.workspace_members AS m ON m.workspace_id = j.workspace_id
           JOIN xoclip.upload_sessions AS uploads ON uploads.id = j.source_id AND uploads.workspace_id = j.workspace_id
           WHERE j.workspace_id = %s AND j.id = %s AND m.user_id = %s AND uploads.status = 'ready'""",
        (workspace_id, job_id, user_id),
    ).fetchone()
