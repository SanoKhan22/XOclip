"""Workspace-owned creator profiles."""

from psycopg.types.json import Jsonb


def list_profiles(conn, workspace_id):
    return conn.execute(
        """SELECT id, name, defaults, twitch_channel FROM xoclip.creators
           WHERE workspace_id = %s ORDER BY created_at, id""", (workspace_id,),
    ).fetchall()


def get(conn, workspace_id, creator_id, *, lock=False):
    query = "SELECT id, name, defaults, twitch_channel FROM xoclip.creators WHERE workspace_id = %s AND id = %s"
    if lock:
        query += " FOR UPDATE"
    return conn.execute(query, (workspace_id, creator_id)).fetchone()


def create(conn, workspace_id, name, defaults):
    return conn.execute(
        """INSERT INTO xoclip.creators (workspace_id, name, defaults)
           VALUES (%s, %s, %s) RETURNING id, name, defaults, twitch_channel""",
        (workspace_id, name, Jsonb(defaults)),
    ).fetchone()


def update(conn, workspace_id, creator_id, name, defaults):
    return conn.execute(
        """UPDATE xoclip.creators SET name = %s, defaults = %s
           WHERE workspace_id = %s AND id = %s RETURNING id, name, defaults, twitch_channel""",
        (name, Jsonb(defaults), workspace_id, creator_id),
    ).fetchone()


def set_twitch_channel(conn, workspace_id, creator_id, channel):
    return conn.execute(
        """UPDATE xoclip.creators SET twitch_channel = %s
           WHERE workspace_id = %s AND id = %s RETURNING id, name, defaults, twitch_channel""",
        (Jsonb(channel) if channel is not None else None, workspace_id, creator_id),
    ).fetchone()
