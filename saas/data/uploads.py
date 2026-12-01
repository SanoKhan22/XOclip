"""Store workspace-scoped upload sessions in PostgreSQL."""


def create(conn, upload_id, workspace_id, user_id, filename, size, key, multipart_id):
    return conn.execute(
        """INSERT INTO xoclip.upload_sessions
        (id, workspace_id, created_by, filename, size_bytes, object_key, multipart_id)
        VALUES (%s, %s, %s, %s, %s, %s, %s) RETURNING *""",
        (upload_id, workspace_id, user_id, filename, size, key, multipart_id),
    ).fetchone()


def for_member(conn, workspace_id, upload_id, user_id, *, lock=False):
    query = """SELECT uploads.*
        FROM xoclip.upload_sessions AS uploads
        JOIN xoclip.workspace_members AS members ON members.workspace_id = uploads.workspace_id
        WHERE uploads.workspace_id = %s AND uploads.id = %s AND members.user_id = %s"""
    if lock:
        query += " FOR UPDATE OF uploads"
    return conn.execute(query, (workspace_id, upload_id, user_id)).fetchone()


def finish(conn, upload_id, status, etag=None, source_seconds=None):
    return conn.execute(
        """UPDATE xoclip.upload_sessions SET status = %s, object_etag = %s, source_seconds = %s
        WHERE id = %s RETURNING *""",
        (status, etag, source_seconds, upload_id),
    ).fetchone()
