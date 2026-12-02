"""Private clip metadata committed with the completed worker attempt."""


def publish(conn, attempt_id, clips):
    with conn.cursor() as cursor:
        cursor.executemany(
            """INSERT INTO xoclip.clip_artifacts
            (attempt_id, clip_id, object_key, object_etag, size_bytes, title, start_seconds, end_seconds,
             thumbnail_key, score, reason, description, hashtags, style, layout, hook, captions)
            VALUES (%(attempt)s, %(id)s, %(key)s, %(etag)s, %(size)s, %(title)s, %(start)s, %(end)s,
                    %(thumbnail_key)s, %(score)s, %(reason)s, %(description)s, %(hashtags)s, %(style)s,
                    %(layout)s, %(hook)s, %(captions)s)""",
            [dict.fromkeys(("thumbnail_key", "score", "reason", "description", "hashtags", "style",
                            "layout", "hook", "captions")) | c | {"attempt": attempt_id} for c in clips],
        )


_VISIBLE = """FROM xoclip.clip_artifacts AS clips
    JOIN xoclip.job_attempts AS attempts ON attempts.id = clips.attempt_id
    JOIN xoclip.jobs AS jobs ON jobs.id = attempts.job_id
    JOIN xoclip.workspace_members AS members ON members.workspace_id = jobs.workspace_id
    WHERE jobs.workspace_id = %s AND jobs.id = %s AND members.user_id = %s
      AND jobs.deleted_at IS NULL AND jobs.status = 'done' AND attempts.status = 'done' AND clips.deleted_at IS NULL"""


def list_for_member(conn, workspace_id, job_id, user_id):
    return conn.execute(
        f"""SELECT clips.clip_id AS id, clips.title, clips.start_seconds AS start,
        clips.end_seconds AS end, clips.size_bytes AS size, clips.thumbnail_key, clips.score, clips.reason, clips.description,
        clips.hashtags, clips.style, clips.layout, clips.hook, clips.captions
        {_VISIBLE} ORDER BY clips.start_seconds, clips.clip_id""",
        (workspace_id, job_id, user_id),
    ).fetchall()


def get_for_member(conn, workspace_id, job_id, user_id, clip_id):
    return conn.execute(f"SELECT clips.* {_VISIBLE} AND clips.clip_id = %s",
                        (workspace_id, job_id, user_id, clip_id)).fetchone()


def update_details(conn, attempt_id, clip_id, title, description):
    return conn.execute(
        """UPDATE xoclip.clip_artifacts SET title = %s, description = %s
           WHERE attempt_id = %s AND clip_id = %s RETURNING title, description""",
        (title, description, attempt_id, clip_id),
    ).fetchone()


def hide(conn, workspace_id, job_id, attempt_id, clip_id):
    conn.execute(
        """UPDATE xoclip.clip_artifacts SET deleted_at = clock_timestamp()
           WHERE attempt_id = %s AND clip_id = %s AND deleted_at IS NULL""",
        (attempt_id, clip_id),
    )
    conn.execute(
        "DELETE FROM xoclip.library_items WHERE workspace_id = %s AND job_id = %s AND clip_id = %s",
        (workspace_id, job_id, clip_id),
    )
