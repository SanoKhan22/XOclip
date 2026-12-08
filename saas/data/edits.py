"""Storage for immutable edit revisions (Goals.md G2.3).

Every function here is insert-or-read. There is no UPDATE and no DELETE, and the database enforces that too: the API
role is granted only SELECT and INSERT on `xoclip.clip_edits`. History that can be rewritten is not history.
"""
from __future__ import annotations

from psycopg.types.json import Jsonb


COLUMNS = """revision, parent_revision, document, content_hash, mutation_id, label, created_at"""


def head(conn, workspace_id, attempt_id, clip_id):
    return conn.execute(
        f"""SELECT {COLUMNS} FROM xoclip.clip_edits
            WHERE workspace_id = %s AND attempt_id = %s AND clip_id = %s
            ORDER BY revision DESC LIMIT 1""",
        (workspace_id, attempt_id, clip_id),
    ).fetchone()


def by_revision(conn, workspace_id, attempt_id, clip_id, revision):
    return conn.execute(
        f"""SELECT {COLUMNS} FROM xoclip.clip_edits
            WHERE workspace_id = %s AND attempt_id = %s AND clip_id = %s AND revision = %s""",
        (workspace_id, attempt_id, clip_id, revision),
    ).fetchone()


def by_mutation(conn, workspace_id, mutation_id):
    """The revision a retried save already produced, if any.

    Scoped to the workspace, matching the unique index: a mutation id identifies one write in one tenant.
    """
    return conn.execute(
        f"""SELECT attempt_id, clip_id, {COLUMNS} FROM xoclip.clip_edits
            WHERE workspace_id = %s AND mutation_id = %s""",
        (workspace_id, mutation_id),
    ).fetchone()


def revisions(conn, workspace_id, attempt_id, clip_id, limit=50):
    return conn.execute(
        f"""SELECT {COLUMNS} FROM xoclip.clip_edits
            WHERE workspace_id = %s AND attempt_id = %s AND clip_id = %s
            ORDER BY revision DESC LIMIT %s""",
        (workspace_id, attempt_id, clip_id, limit),
    ).fetchall()


def insert(conn, workspace_id, attempt_id, clip_id, *, revision, parent_revision, document, content_hash,
           mutation_id, label, created_by):
    """Append one revision.

    `revision` is computed by the caller under the row lock (`lock_clip`) rather than by a sequence, because revisions
    are per clip and must be dense: a gap would make "revision 4" ambiguous.
    """
    return conn.execute(
        f"""INSERT INTO xoclip.clip_edits
              (workspace_id, attempt_id, clip_id, revision, parent_revision, document, content_hash,
               mutation_id, label, created_by)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
            RETURNING {COLUMNS}""",
        (workspace_id, attempt_id, clip_id, revision, parent_revision, Jsonb(document), content_hash,
         mutation_id, label, created_by),
    ).fetchone()


def lock_clip(conn, attempt_id, clip_id):
    """Serialise saves for one clip.

    The optimistic check (`base_revision == head`) is not enough on its own: two requests can both read head=3 and both
    try to write revision 4. The primary key would then reject one with a raw database error. Taking an advisory lock
    first turns that race into an ordered pair of requests, so the second sees the first's head and gets a clean 409.
    """
    conn.execute("SELECT pg_advisory_xact_lock(hashtext(%s))", (f"{attempt_id}:{clip_id}",))
