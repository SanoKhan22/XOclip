"""Private clip metadata committed with the completed worker attempt."""


def publish(conn, attempt_id, clips):
    with conn.cursor() as cursor:
        cursor.executemany(
            """INSERT INTO xoclip.clip_artifacts
            (attempt_id, clip_id, object_key, object_etag, size_bytes, title, start_seconds, end_seconds)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s)""",
            [(attempt_id, c["id"], c["key"], c["etag"], c["size"], c["title"], c["start"], c["end"]) for c in clips],
        )


_VISIBLE = """FROM xoclip.clip_artifacts AS clips
    JOIN xoclip.job_attempts AS attempts ON attempts.id = clips.attempt_id
    JOIN xoclip.jobs AS jobs ON jobs.id = attempts.job_id
    JOIN xoclip.workspace_members AS members ON members.workspace_id = jobs.workspace_id
    WHERE jobs.workspace_id = %s AND jobs.id = %s AND members.user_id = %s
      AND jobs.status = 'done' AND attempts.status = 'done'"""


def list_for_member(conn, workspace_id, job_id, user_id):
    return conn.execute(
        f"""SELECT clips.clip_id AS id, clips.title, clips.start_seconds AS start,
        clips.end_seconds AS end, clips.size_bytes AS size
        {_VISIBLE} ORDER BY clips.start_seconds, clips.clip_id""",
        (workspace_id, job_id, user_id),
    ).fetchall()


def get_for_member(conn, workspace_id, job_id, user_id, clip_id):
    return conn.execute(f"SELECT clips.* {_VISIBLE} AND clips.clip_id = %s",
                        (workspace_id, job_id, user_id, clip_id)).fetchone()
