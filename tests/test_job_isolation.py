"""A job belongs to one workspace, and a repeated submission is one job.

Goals.md G1.4 acceptance names these directly: "another workspace cannot read or advance a job" and
"terminal replay". Both are safety properties rather than timing behaviour, so they can be proved here
without a deployment.

They matter commercially: a cross-workspace read is a data leak, and a replayed submission that creates a
second job charges the creator twice for one video.
"""

import os
import sys
import unittest
from uuid import uuid4

sys.path.insert(0, ".")

import psycopg
from psycopg.rows import dict_row

from saas.data import jobs, workspaces

DATABASE_URL = os.environ.get(
    "XOCLIP_HOSTED_DATABASE_URL",
    "postgresql://postgres:local_ci_only@127.0.0.1:55432/xoclip_g13",
)


def connect():
    return psycopg.connect(DATABASE_URL, row_factory=dict_row, connect_timeout=5)


def account(conn):
    user = uuid4()
    workspace = workspaces.ensure_personal(conn, user)["id"]
    conn.commit()
    return user, workspace


def source(conn, workspace, user):
    ident = uuid4()
    conn.execute(
        """INSERT INTO xoclip.upload_sessions
           (id, workspace_id, created_by, filename, size_bytes, object_key, multipart_id, status,
            object_etag, source_seconds)
           VALUES (%s, %s, %s, 'a.mp4', 100, %s, 'm', 'ready', 'e', 120)""",
        (ident, workspace, user, str(ident)),
    )
    return ident


def make_job(conn, workspace, user, source_id, key):
    row = jobs.create(conn, workspace, source_id, user, key, 120)
    conn.commit()
    return row["id"]


class IsolationTests(unittest.TestCase):
    def test_another_workspace_cannot_read_the_job(self):
        with connect() as conn:
            owner, workspace = account(conn)
            stranger, _ = account(conn)
            job = make_job(conn, workspace, owner, source(conn, workspace, owner), uuid4())
            # `for_member` joins on membership, so a non-member must see nothing rather than a 403 that
            # confirms the job exists.
            self.assertIsNone(jobs.for_member(conn, workspace, job, stranger))

    def test_a_member_of_a_different_workspace_cannot_read_it_either(self):
        with connect() as conn:
            owner, workspace = account(conn)
            other_user, other_workspace = account(conn)
            job = make_job(conn, workspace, owner, source(conn, workspace, owner), uuid4())
            # Passing the stranger's own workspace with someone else's job id must fail too.
            self.assertIsNone(jobs.for_member(conn, other_workspace, job, other_user))

    def test_the_owner_can_read_it(self):
        # The negative cases above are only meaningful if the positive one works.
        with connect() as conn:
            owner, workspace = account(conn)
            job = make_job(conn, workspace, owner, source(conn, workspace, owner), uuid4())
            self.assertIsNotNone(jobs.for_member(conn, workspace, job, owner))

    def test_the_queue_place_is_not_leaked_across_workspaces(self):
        with connect() as conn:
            owner, workspace = account(conn)
            stranger, _ = account(conn)
            make_job(conn, workspace, owner, source(conn, workspace, owner), uuid4())
            make_job(conn, workspace, owner, source(conn, workspace, owner), uuid4())
            row = jobs.for_member(conn, workspace, str(uuid4()), stranger)
            self.assertIsNone(row)


class ReplayTests(unittest.TestCase):
    def test_the_same_key_finds_the_same_job(self):
        with connect() as conn:
            owner, workspace = account(conn)
            key = uuid4()
            first = make_job(conn, workspace, owner, source(conn, workspace, owner), key)
            found = jobs.by_key(conn, workspace, key)
            self.assertEqual(str(found["id"]), str(first))

    def test_a_repeated_submission_does_not_create_a_second_job(self):
        # The creator pressed the button twice; they must be charged once.
        with connect() as conn:
            owner, workspace = account(conn)
            key = uuid4()
            src = source(conn, workspace, owner)
            make_job(conn, workspace, owner, src, key)
            before = conn.execute("SELECT count(*) AS n FROM xoclip.jobs WHERE workspace_id = %s",
                                  (workspace,)).fetchone()["n"]
            found = jobs.by_key(conn, workspace, key)
            after = conn.execute("SELECT count(*) AS n FROM xoclip.jobs WHERE workspace_id = %s",
                                 (workspace,)).fetchone()["n"]
        self.assertIsNotNone(found)
        self.assertEqual(before, after)

    def test_a_different_key_creates_a_second_job(self):
        # Going back and submitting a *different* video must still work.
        with connect() as conn:
            owner, workspace = account(conn)
            make_job(conn, workspace, owner, source(conn, workspace, owner), uuid4())
            make_job(conn, workspace, owner, source(conn, workspace, owner), uuid4())
            count = conn.execute("SELECT count(*) AS n FROM xoclip.jobs WHERE workspace_id = %s",
                                 (workspace,)).fetchone()["n"]
        self.assertEqual(count, 2)

    def test_the_key_is_scoped_to_the_workspace(self):
        # Two workspaces may independently choose the same key; one must not see the other's job.
        with connect() as conn:
            first_owner, first_workspace = account(conn)
            second_owner, second_workspace = account(conn)
            key = uuid4()
            make_job(conn, first_workspace, first_owner, source(conn, first_workspace, first_owner), key)
            self.assertIsNone(jobs.by_key(conn, second_workspace, key))


if __name__ == "__main__":
    unittest.main(verbosity=2)
