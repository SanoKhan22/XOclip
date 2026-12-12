from typing import Literal
"""Private clip metadata committed with the completed worker attempt."""

from psycopg.types.json import Jsonb


def publish(conn, attempt_id, clips):
    recommended = sorted(
        (clip for clip in clips if clip.get("selection_model") and clip.get("selection_prompt")
         and clip.get("score") is not None),
        key=lambda clip: (-clip["score"], clip["start"], clip["id"]),
    )
    ranks = {clip["id"]: rank for rank, clip in enumerate(recommended, 1)}
    with conn.cursor() as cursor:
        cursor.executemany(
            """INSERT INTO xoclip.clip_artifacts
            (attempt_id, clip_id, object_key, object_etag, size_bytes, title, start_seconds, end_seconds,
             thumbnail_key, score, reason, description, hashtags, style, layout, hook, captions, dimensions,
             selection_model, selection_prompt, recommendation_rank, scored_at)
            VALUES (%(attempt)s, %(id)s, %(key)s, %(etag)s, %(size)s, %(title)s, %(start)s, %(end)s,
                    %(thumbnail_key)s, %(score)s, %(reason)s, %(description)s, %(hashtags)s, %(style)s,
                    %(layout)s, %(hook)s, %(captions)s,
                    %(dimensions)s,
                    %(selection_model)s, %(selection_prompt)s, %(recommendation_rank)s, %(scored_at)s)""",
            [dict.fromkeys(("thumbnail_key", "score", "reason", "description", "hashtags", "style",
                            "layout", "hook", "captions", "selection_model", "selection_prompt", "scored_at")) | c |
             {"dimensions": Jsonb(c["dimensions"]) if c.get("dimensions") else None} |
             {"attempt": attempt_id, "recommendation_rank": ranks.get(c["id"])} for c in clips],
        )


_VISIBLE = """FROM xoclip.clip_artifacts AS clips
    JOIN xoclip.job_attempts AS attempts ON attempts.id = clips.attempt_id
    JOIN xoclip.jobs AS jobs ON jobs.id = attempts.job_id
    JOIN xoclip.workspace_members AS members ON members.workspace_id = jobs.workspace_id
    WHERE jobs.workspace_id = %s AND jobs.id = %s AND members.user_id = %s
      AND jobs.deleted_at IS NULL AND jobs.status = 'done' AND attempts.status = 'done' AND clips.deleted_at IS NULL"""


# The SAVED edit document, when one exists. `clip_artifacts` is only rewritten when an EXPORT finishes, so a card built
# from it alone shows stale style/layout/length once a creator saves an edit - the owner saw the grid disagree with both
# editors. This is the same precedence the renderer uses. LEFT JOIN, because most clips have never been edited.
CLIP_CARD_COLUMNS = """clips.clip_id AS id, clips.title, clips.start_seconds AS start,
        (SELECT e.document FROM xoclip.clip_edits AS e
          WHERE e.attempt_id = clips.attempt_id AND e.clip_id = clips.clip_id
          ORDER BY e.revision DESC LIMIT 1) AS edit_document,
        clips.end_seconds AS end, clips.size_bytes AS size, clips.thumbnail_key, clips.score, clips.reason, clips.description,
        clips.hashtags, clips.style, clips.layout, clips.hook, clips.captions, clips.dimensions,
        clips.recommendation_rank, md5(clips.object_key) AS media_revision, clips.object_key"""


def list_for_member(conn, workspace_id, job_id, user_id):
    return conn.execute(
        f"""SELECT {CLIP_CARD_COLUMNS} {_VISIBLE} ORDER BY clips.start_seconds, clips.clip_id""",
        (workspace_id, job_id, user_id),
    ).fetchall()


def get_for_member(conn, workspace_id, job_id, user_id, clip_id):
    return conn.execute(f"SELECT clips.* {_VISIBLE} AND clips.clip_id = %s",
                        (workspace_id, job_id, user_id, clip_id)).fetchone()


# The outcome kinds the `clip_choice_events` table accepts (migration 0037). One tuple, imported by the request model,
# because the previous arrangement had the table widened to five kinds and the API still refusing three of them.
OutcomeKind = Literal["impression", "opened", "download_requested", "exported", "published"]
OUTCOME_KINDS: tuple[str, ...] = ("impression", "opened", "download_requested", "exported", "published")


def choice_metadata(conn, workspace_id, job_id, user_id, ids):
    rows = conn.execute(
        f"""SELECT clips.clip_id, clips.attempt_id, md5(clips.object_key) AS media_revision,
        clips.score, clips.selection_model, clips.selection_prompt, clips.recommendation_rank,
        EXISTS (SELECT 1 FROM xoclip.clip_remakes AS remake
                WHERE remake.attempt_id = clips.attempt_id AND remake.clip_id = clips.clip_id
                  AND remake.status = 'done') AS is_remake
        {_VISIBLE} AND clips.clip_id = ANY(%s)""",
        (workspace_id, job_id, user_id, ids),
    ).fetchall()
    return {row["clip_id"]: row for row in rows}


def record_choices(conn, workspace_id, job_id, user_id, events, metadata):
    with conn.cursor() as cursor:
        cursor.executemany(
            """INSERT INTO xoclip.clip_choice_events
            (workspace_id, job_id, user_id, attempt_id, clip_id, media_revision,
             kind, surface, position, sort, filters, score, model, prompt_version, recommendation_rank, is_remake,
             event_id)
            VALUES (%(workspace_id)s, %(job_id)s, %(user_id)s, %(attempt_id)s, %(clip_id)s, %(media_revision)s,
                    %(kind)s, %(surface)s, %(position)s, %(sort)s, %(filters)s, %(score)s, %(selection_model)s,
                    %(selection_prompt)s, %(recommendation_rank)s, %(is_remake)s, %(event_id)s)
            ON CONFLICT DO NOTHING""",
            [event | metadata[event["clip_id"]] | {
                "workspace_id": workspace_id, "job_id": job_id, "user_id": user_id, "filters": Jsonb(event["filters"]),
            } for event in events],
        )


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

# Search across a creator's own clips (Goals.md G4.4).
#
# The workspace is part of the WHERE clause, not a filter applied afterwards: a caller that forgot it would otherwise read
# another creator's clips, and the mistake would be invisible in a result that merely looked too long. Membership is joined
# the same way the rest of this module does it, so a user who is not a member sees nothing even inside their own workspace.
_SEARCH = """FROM xoclip.clip_artifacts AS clips
    JOIN xoclip.job_attempts AS attempts ON attempts.id = clips.attempt_id
    JOIN xoclip.jobs AS jobs ON jobs.id = attempts.job_id
    JOIN xoclip.workspace_members AS members ON members.workspace_id = jobs.workspace_id
    WHERE jobs.workspace_id = %(workspace)s AND members.user_id = %(user)s
      AND jobs.deleted_at IS NULL AND jobs.status = 'done' AND attempts.status = 'done' AND clips.deleted_at IS NULL
      AND to_tsvector('simple', coalesce(clips.search_text, '')) @@ websearch_to_tsquery('simple', %(query)s)"""


def search(conn, workspace_id, user_id, query, limit=50):
    """Clips matching `query`, best match first.

    `websearch_to_tsquery` rather than `to_tsquery`: it accepts what a person types - plain words, quoted phrases, `or` - and
    never raises on punctuation. `to_tsquery` rejects the whole query on one unbalanced quote, which reaches the creator as a
    500 for a typo in a search box.

    Ranking is `ts_rank_cd`, a lexical score. It is not semantic and this docstring says so, because a creator who searches
    for a synonym and finds nothing should be told the search is by word rather than left to conclude their clip is gone.
    """
    if not query or not query.strip():
        return []
    try:
        return conn.execute(
            f"""SELECT clips.clip_id, clips.attempt_id, jobs.id AS job_id, clips.title,
                       ts_rank_cd(to_tsvector('simple', coalesce(clips.search_text, '')),
                                  websearch_to_tsquery('simple', %(query)s)) AS rank,
                       ts_headline('simple', coalesce(clips.search_text, ''),
                                   websearch_to_tsquery('simple', %(query)s),
                                   'StartSel=<b>,StopSel=</b>,MaxFragments=1,MaxWords=12,MinWords=4') AS excerpt
                {_SEARCH}
                ORDER BY rank DESC, clips.clip_id
                LIMIT %(limit)s""",
            {"query": query, "workspace": workspace_id, "user": user_id, "limit": limit},
        ).fetchall()
    except Exception:  # noqa: BLE001 - a malformed query is an empty result, not a 500
        return []


def search_text_for(clip) -> str:
    """The string a clip is searched by, built from what the clip actually carries.

    Built here rather than in the worker so the rule is one rule: title, hook, description, hashtags and the words the
    selection marked as carrying the punch. Deliberately NOT the whole transcript - that lives in object storage and belongs
    to the source, not to one clip, so including it would make every clip from a video match every other one.
    """
    parts = [clip.get("title"), clip.get("hook"), clip.get("description")]
    parts.extend(clip.get("hashtags") or [])
    parts.extend(clip.get("highlight_words") or [])
    return " ".join(str(part).replace("#", " ") for part in parts if part).strip()[:4000]
