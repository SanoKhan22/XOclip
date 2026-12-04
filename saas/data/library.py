"""Personal saved media references within a hosted workspace."""


def lock(conn, workspace_id, user_id):
    # Serialize edits only for this account's library, including the collection limit checks.
    conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))",
                 (f"library:{workspace_id}:{user_id}",))


def snapshot(conn, workspace_id, user_id):
    collections = {}
    favourites = []
    # Read a single statement snapshot so a concurrent edit cannot split the collection and item reads.
    rows = conn.execute(
        """SELECT c.id, c.name, i.job_id, i.clip_id, c.created_at AS collection_at, i.created_at AS saved_at
             FROM xoclip.library_collections c
             LEFT JOIN xoclip.library_items i
               ON (i.workspace_id, i.user_id, i.collection_id) = (c.workspace_id, c.user_id, c.id)
            WHERE c.workspace_id = %s AND c.user_id = %s
            UNION ALL
           SELECT NULL, NULL, job_id, clip_id, NULL, created_at
             FROM xoclip.library_items
            WHERE workspace_id = %s AND user_id = %s AND collection_id IS NULL
            ORDER BY collection_at NULLS FIRST, id, saved_at, job_id, clip_id
           """, (workspace_id, user_id, workspace_id, user_id),
    ).fetchall()
    for row in rows:
        collection_id = row["id"]
        target = favourites
        if collection_id:
            collection = collections.setdefault(collection_id, {
                "id": collection_id, "name": row["name"], "clips": [],
            })
            target = collection["clips"]
        job_id, clip_id = row["job_id"], row["clip_id"]
        if job_id:
            target.append(f"c:{job_id}.{clip_id}" if clip_id else f"j:{job_id}")
    return {"favourites": favourites, "collections": list(collections.values())}


def video_favourites(conn, workspace_id, user_id, job_ids):
    if not job_ids:
        return []
    rows = conn.execute(
        """SELECT job_id FROM xoclip.library_items
           WHERE workspace_id = %s AND user_id = %s AND collection_id IS NULL
             AND clip_id IS NULL AND job_id = ANY(%s::uuid[])
           ORDER BY created_at, job_id""",
        (workspace_id, user_id, job_ids),
    ).fetchall()
    return [f"j:{row['job_id']}" for row in rows]


def get_collection(conn, workspace_id, user_id, collection_id):
    return conn.execute(
        "SELECT id FROM xoclip.library_collections WHERE workspace_id = %s AND user_id = %s AND id = %s",
        (workspace_id, user_id, collection_id),
    ).fetchone()


def create_collection(conn, workspace_id, user_id, name):
    conn.execute(
        "INSERT INTO xoclip.library_collections (workspace_id, user_id, name) VALUES (%s, %s, %s)",
        (workspace_id, user_id, name),
    )


def rename_collection(conn, workspace_id, user_id, collection_id, name):
    conn.execute(
        "UPDATE xoclip.library_collections SET name = %s WHERE workspace_id = %s AND user_id = %s AND id = %s",
        (name, workspace_id, user_id, collection_id),
    )


def delete_collection(conn, workspace_id, user_id, collection_id):
    conn.execute("DELETE FROM xoclip.library_collections WHERE workspace_id = %s AND user_id = %s AND id = %s",
                 (workspace_id, user_id, collection_id))


def add_item(conn, workspace_id, user_id, collection_id, job_id, clip_id):
    conn.execute(
        """INSERT INTO xoclip.library_items (workspace_id, user_id, collection_id, job_id, clip_id)
           VALUES (%s, %s, %s, %s, %s) ON CONFLICT DO NOTHING""",
        (workspace_id, user_id, collection_id, job_id, clip_id),
    )


def remove_item(conn, workspace_id, user_id, collection_id, job_id, clip_id):
    conn.execute(
        """DELETE FROM xoclip.library_items WHERE workspace_id = %s AND user_id = %s
           AND collection_id IS NOT DISTINCT FROM %s AND job_id = %s AND clip_id IS NOT DISTINCT FROM %s""",
        (workspace_id, user_id, collection_id, job_id, clip_id),
    )
