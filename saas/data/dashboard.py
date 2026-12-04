"""Read the personal dashboard from one PostgreSQL statement snapshot."""

from .artifacts import CLIP_CARD_COLUMNS
from .jobs import JOB_CARD_COLUMNS, RECENT_JOB_ROWS


def bootstrap(conn, user_id, job_id, page_size):
    # Every branch starts from this user's personal workspace and membership.
    # The extra recent row only determines whether a next page exists.
    return conn.execute(
        f"""WITH personal AS (
            SELECT w.id, m.role FROM xoclip.workspaces w
            JOIN xoclip.workspace_members m ON m.workspace_id = w.id AND m.user_id = w.personal_owner_id
            WHERE w.personal_owner_id = %(user_id)s
        ), recent AS (
            {RECENT_JOB_ROWS}
            WHERE jobs.workspace_id = (SELECT id FROM personal)
              AND members.user_id = %(user_id)s AND jobs.deleted_at IS NULL
            ORDER BY jobs.created_at DESC, jobs.id DESC LIMIT %(scan_size)s
        ), selected AS (
            SELECT {JOB_CARD_COLUMNS} FROM personal
            JOIN xoclip.jobs jobs ON jobs.workspace_id = personal.id
            JOIN xoclip.upload_sessions uploads ON uploads.id = jobs.source_id AND uploads.workspace_id = personal.id
            WHERE jobs.id = %(job_id)s AND jobs.deleted_at IS NULL
        ), selected_clips AS (
            SELECT {CLIP_CARD_COLUMNS} FROM selected
            JOIN xoclip.job_attempts attempts ON attempts.job_id = selected.id
            JOIN xoclip.clip_artifacts clips ON clips.attempt_id = attempts.id
            WHERE selected.status = 'done' AND attempts.status = 'done' AND clips.deleted_at IS NULL
        )
        SELECT row_to_json(personal) AS workspace,
            ARRAY(SELECT row_to_json(recent) FROM recent ORDER BY created_at DESC, id DESC) AS jobs,
            ARRAY(
                SELECT items.job_id FROM xoclip.library_items items
                WHERE items.workspace_id = personal.id AND items.user_id = %(user_id)s
                  AND items.collection_id IS NULL AND items.clip_id IS NULL
                  AND items.job_id IN (SELECT id FROM recent ORDER BY created_at DESC, id DESC LIMIT %(page_size)s)
                ORDER BY items.created_at, items.job_id
            ) AS favourites,
            (SELECT row_to_json(selected) FROM selected) AS selected,
            ARRAY(SELECT row_to_json(selected_clips) FROM selected_clips ORDER BY start, id) AS clips
        FROM personal""",
        {"user_id": user_id, "job_id": job_id, "page_size": page_size, "scan_size": page_size + 1},
    ).fetchone()
