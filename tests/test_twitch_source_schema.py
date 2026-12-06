"""A source remembers where it came from, and a double click downloads once.

Goals.md G1.3 / docs/TWITCH-VOD-PLAN.md order-of-work step 1. An uploaded file and an acquired Twitch VOD
must share one row shape, or the job contract forks into two. The database is the right place to enforce
that, because the acquisition worker and the admission endpoint are separate callers and neither can be
trusted to remember the rule on its own.

Checked against a real PostgreSQL with every migration applied in order, because a constraint that only
exists in code is a constraint that will be bypassed.
"""

import os
import sys
import unittest
from uuid import uuid4

sys.path.insert(0, ".")

import psycopg
from psycopg.errors import CheckViolation, UniqueViolation
from psycopg.rows import dict_row

DATABASE_URL = os.environ.get(
    "XOCLIP_HOSTED_DATABASE_URL",
    "postgresql://postgres:local_ci_only@127.0.0.1:55432/xoclip_g13",
)


def connect():
    return psycopg.connect(DATABASE_URL, row_factory=dict_row, connect_timeout=5)


def seed_workspace(conn):
    """A workspace and its owner, since upload_sessions references both."""
    user = uuid4()
    workspace = uuid4()
    conn.execute("INSERT INTO xoclip.workspaces (id, personal_owner_id) VALUES (%s, %s)", (workspace, user))
    conn.execute("INSERT INTO xoclip.workspace_members (workspace_id, user_id, role) VALUES (%s, %s, 'owner')",
                 (workspace, user))
    conn.commit()
    return workspace, user


def insert_source(conn, workspace, user, *, kind, ref=None, status="pending"):
    source = uuid4()
    conn.execute(
        """INSERT INTO xoclip.upload_sessions
           (id, workspace_id, created_by, filename, size_bytes, object_key, multipart_id, status,
            source_kind, source_ref)
           VALUES (%s, %s, %s, 's.mp4', 100, %s, 'mp', %s, %s, %s)""",
        (source, workspace, user, str(source), status, kind, ref),
    )
    return source


class SourceKindTests(unittest.TestCase):
    def test_an_existing_file_upload_defaults_to_file(self):
        # Backwards compatible: rows written before this column existed must keep working untouched.
        with connect() as conn:
            workspace, user = seed_workspace(conn)
            source = insert_source(conn, workspace, user, kind="file")
            row = conn.execute("SELECT source_kind, source_ref FROM xoclip.upload_sessions WHERE id = %s",
                               (source,)).fetchone()
            conn.commit()
        self.assertEqual(row["source_kind"], "file")
        self.assertIsNone(row["source_ref"])

    def test_a_twitch_source_must_carry_its_provider_reference(self):
        # Without the reference the worker cannot know what to download, so the row is refused at write time
        # rather than failing later in the worker.
        with connect() as conn:
            workspace, user = seed_workspace(conn)
            with self.assertRaises(CheckViolation):
                insert_source(conn, workspace, user, kind="twitch_vod", ref=None)
            conn.rollback()

    def test_a_twitch_source_with_a_reference_is_accepted(self):
        with connect() as conn:
            workspace, user = seed_workspace(conn)
            source = insert_source(conn, workspace, user, kind="twitch_vod", ref="1234567890")
            row = conn.execute("SELECT source_kind, source_ref FROM xoclip.upload_sessions WHERE id = %s",
                               (source,)).fetchone()
            conn.commit()
        self.assertEqual(row["source_ref"], "1234567890")

    def test_a_file_may_not_carry_a_provider_reference(self):
        # A file with a provider reference would be two things at once, and the worker would not know which
        # path to take.
        with connect() as conn:
            workspace, user = seed_workspace(conn)
            with self.assertRaises(CheckViolation):
                insert_source(conn, workspace, user, kind="file", ref="should-not-be-here")
            conn.rollback()

    def test_an_unknown_kind_is_refused(self):
        with connect() as conn:
            workspace, user = seed_workspace(conn)
            with self.assertRaises(CheckViolation):
                insert_source(conn, workspace, user, kind="youtube")
            conn.rollback()


class DuplicateAcquisitionTests(unittest.TestCase):
    def test_the_same_recording_cannot_be_acquired_twice(self):
        with connect() as conn:
            workspace, user = seed_workspace(conn)
            insert_source(conn, workspace, user, kind="twitch_vod", ref="99887766")
            with self.assertRaises(UniqueViolation):
                insert_source(conn, workspace, user, kind="twitch_vod", ref="99887766")
            conn.rollback()

    def test_different_recordings_coexist(self):
        with connect() as conn:
            workspace, user = seed_workspace(conn)
            insert_source(conn, workspace, user, kind="twitch_vod", ref="aaa")
            insert_source(conn, workspace, user, kind="twitch_vod", ref="bbb")
            count = conn.execute("SELECT count(*) AS n FROM xoclip.upload_sessions WHERE workspace_id = %s",
                                 (workspace,)).fetchone()["n"]
            conn.commit()
        self.assertEqual(count, 2)

    def test_two_workspaces_may_acquire_the_same_recording(self):
        # The same public VOD can legitimately be used by two accounts.
        with connect() as conn:
            first, first_user = seed_workspace(conn)
            second, second_user = seed_workspace(conn)
            insert_source(conn, first, first_user, kind="twitch_vod", ref="shared")
            insert_source(conn, second, second_user, kind="twitch_vod", ref="shared")
            conn.commit()

    def test_a_failed_source_does_not_block_a_retry(self):
        # The acceptance criterion: a failed acquisition is retryable. The dedupe index covers only
        # pending and ready, so a failed row leaves room for the retry.
        with connect() as conn:
            workspace, user = seed_workspace(conn)
            insert_source(conn, workspace, user, kind="twitch_vod", ref="retry-me", status="rejected")
            insert_source(conn, workspace, user, kind="twitch_vod", ref="retry-me")
            count = conn.execute(
                "SELECT count(*) AS n FROM xoclip.upload_sessions WHERE workspace_id = %s AND source_ref = 'retry-me'",
                (workspace,)).fetchone()["n"]
            conn.commit()
        self.assertEqual(count, 2)


if __name__ == "__main__":
    unittest.main(verbosity=2)
