"""Successful model checks and the model currently selected for new jobs."""

from uuid import uuid4

ACTIVE_MODEL = """SELECT model FROM xoclip.recorded_ai_model_checks
                  WHERE activated_at IS NOT NULL
                  ORDER BY activated_at DESC, id DESC LIMIT 1"""


def active_model(conn):
    row = conn.execute(ACTIVE_MODEL).fetchone()
    return row["model"] if row else None


def record_test(conn, operator, model):
    test_id = uuid4()
    conn.execute(
        "INSERT INTO xoclip.recorded_ai_model_checks (id, tested_by, model) VALUES (%s, %s, %s)",
        (test_id, operator, model),
    )
    return test_id


def activate(conn, operator, test_id):
    # Serialize operator changes. Replaying a test never restores an older default.
    conn.execute("SELECT pg_advisory_xact_lock(75690182)")
    row = conn.execute(
        """UPDATE xoclip.recorded_ai_model_checks SET activated_at = clock_timestamp()
           WHERE id = %s AND tested_by = %s AND activated_at IS NULL
             AND tested_at >= clock_timestamp() - interval '15 minutes'
           RETURNING model""",
        (test_id, operator),
    ).fetchone()
    if row:
        return row["model"]
    previous = conn.execute(
        """SELECT model FROM xoclip.recorded_ai_model_checks
           WHERE id = %s AND tested_by = %s AND activated_at IS NOT NULL""",
        (test_id, operator),
    ).fetchone()
    if previous and previous["model"] == active_model(conn):
        return previous["model"]
    return None
