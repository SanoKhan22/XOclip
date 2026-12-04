"""PostgreSQL storage for hosted workspaces."""

from uuid import UUID

import psycopg
from psycopg.rows import dict_row


def list_for_user(conn: psycopg.Connection, user_id: UUID):
    return conn.execute(
        "SELECT workspace_id AS id, role FROM xoclip.workspace_members WHERE user_id = %s ORDER BY workspace_id",
        (user_id,),
    ).fetchall()


def get_for_user(conn: psycopg.Connection, workspace_id: UUID, user_id: UUID):
    return conn.execute(
        "SELECT workspace_id AS id, role FROM xoclip.workspace_members WHERE workspace_id = %s AND user_id = %s",
        (workspace_id, user_id),
    ).fetchone()


def personal_for_user(conn: psycopg.Connection, user_id: UUID):
    return conn.execute(
        """SELECT w.id, m.role FROM xoclip.workspaces w
           JOIN xoclip.workspace_members m ON m.workspace_id = w.id AND m.user_id = w.personal_owner_id
           WHERE w.personal_owner_id = %s""",
        (user_id,),
    ).fetchone()


def open_database(database_url: str):
    return psycopg.connect(database_url, row_factory=dict_row, connect_timeout=5)


def ensure_personal(conn: psycopg.Connection, user_id: UUID):
    workspace = conn.execute(
        """INSERT INTO xoclip.workspaces (personal_owner_id) VALUES (%s)
        ON CONFLICT (personal_owner_id) DO NOTHING RETURNING id""",
        (user_id,),
    ).fetchone()
    if workspace is None:
        # A concurrent insert can win. The next statement sees the committed workspace.
        workspace = conn.execute(
            "SELECT id FROM xoclip.workspaces WHERE personal_owner_id = %s", (user_id,)
        ).fetchone()
    conn.execute(
        """INSERT INTO xoclip.workspace_members (workspace_id, user_id, role) VALUES (%s, %s, 'owner')
        ON CONFLICT (workspace_id, user_id) DO NOTHING""",
        (workspace["id"], user_id),
    )
    return get_for_user(conn, workspace["id"], user_id)
