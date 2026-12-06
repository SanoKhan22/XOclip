"""Queue position: a waiting job reports how many jobs are ahead of it, and a running one stops reporting a place.

A creator sitting behind a backlog needs to tell "queued, four ahead of me" apart from "stuck". OpusClip returns
`posInQueue`; this is the same idea over the queue that already exists — `xoclip.jobs` with `status = 'queued'`,
ordered by the admission order the dispatcher already uses.

The number must only ever move forward (never grow while a job waits), must count by the queue's own ordering, and
must disappear once the job starts: a running job has no place in a queue.
"""

import os
import sys
from datetime import datetime, timedelta, timezone
from uuid import uuid4

sys.path.insert(0, ".")
from saas.api.jobs import _view
from saas.data import jobs, workspaces

fails = []


def check(name, got, want=True):
    ok = want(got) if callable(want) else got == want
    print(("PASS " if ok else "FAIL ") + name + ("" if ok else f"   got {got!r}"))
    ok or fails.append(name)


def seed_workspace(conn):
    owner = uuid4()
    workspace = workspaces.ensure_personal(conn, owner)["id"]
    source = uuid4()
    conn.execute(
        """INSERT INTO xoclip.upload_sessions
        (id, workspace_id, created_by, filename, size_bytes, object_key, multipart_id, status, object_etag, source_seconds)
        VALUES (%s, %s, %s, 'fixture.mp4', 100, %s, 'fixture', 'ready', 'fixture-etag', 60)""",
        (source, workspace, owner, str(source)),
    )
    return owner, workspace, source


def add_job(conn, workspace, source, owner, *, created_at, status="queued"):
    """One admitted job and its first attempt, the way admission creates them.

    The attempt carries the queue position, so a job without one is not in the queue at all.
    """
    row = conn.execute(
        """INSERT INTO xoclip.jobs
        (workspace_id, source_id, created_by, idempotency_key, source_seconds, status, created_at)
        VALUES (%s, %s, %s, gen_random_uuid(), 60, %s, %s) RETURNING id""",
        (workspace, source, owner, status, created_at),
    ).fetchone()
    conn.execute(
        """INSERT INTO xoclip.job_attempts (job_id, attempt_no, status, created_at)
        VALUES (%s, 1, 'queued', %s)""",
        (row["id"], created_at),
    )
    return row["id"]


def position_of(conn, job_id):
    return jobs.queue_position(conn, job_id)


def main():
    url = os.environ["XOCLIP_HOSTED_DATABASE_URL"]
    with workspaces.open_database(url) as conn:
        conn.execute("TRUNCATE xoclip.jobs, xoclip.job_attempts, xoclip.upload_sessions CASCADE")
        conn.commit()

        owner, workspace, source = seed_workspace(conn)
        now = datetime.now(timezone.utc)

        # Three jobs ahead of ours, admitted one second apart, plus our own.
        ahead = [add_job(conn, workspace, source, owner, created_at=now - timedelta(seconds=n)) for n in (30, 20, 10)]
        mine = add_job(conn, workspace, source, owner, created_at=now)

        check("a queued job reports its place", position_of(conn, mine), 3)
        check("the first job in the queue is zero", position_of(conn, ahead[0]), 0)
        check("a middle job counts only what is ahead", position_of(conn, ahead[1]), 1)

        # The head of the queue starts: everything behind it moves up one.
        conn.execute("UPDATE xoclip.jobs SET status = 'running' WHERE id = %s", (ahead[0],))
        conn.execute("UPDATE xoclip.job_attempts SET status = 'running' WHERE job_id = %s", (ahead[0],))
        conn.commit()
        check("a running job has no place in the queue", position_of(conn, ahead[0]), None)
        check("the queue closes up behind it", position_of(conn, mine), 2)

        # A job that finishes leaves the queue entirely and is not counted.
        conn.execute("UPDATE xoclip.jobs SET status = 'done' WHERE id = %s", (ahead[1],))
        conn.execute("UPDATE xoclip.job_attempts SET status = 'done' WHERE job_id = %s", (ahead[1],))
        conn.commit()
        check("a finished job is not counted", position_of(conn, mine), 1)

        # The number only ever falls for a waiting job.
        seen = [position_of(conn, mine)]
        for job in ahead[1:]:
            conn.execute("UPDATE xoclip.jobs SET status = 'running' WHERE id = %s", (job,))
            conn.execute("UPDATE xoclip.job_attempts SET status = 'running' WHERE job_id = %s", (job,))
            conn.commit()
            seen.append(position_of(conn, mine))
        check("the place never grows while waiting", seen, lambda s: s == sorted(s, reverse=True))
        check("the last job reaches the front", position_of(conn, mine), 0)

        # Started, it stops reporting a place.
        conn.execute("UPDATE xoclip.jobs SET status = 'running' WHERE id = %s", (mine,))
        conn.execute("UPDATE xoclip.job_attempts SET status = 'running' WHERE job_id = %s", (mine,))
        conn.commit()
        check("a started job reports no place", position_of(conn, mine), None)

        # A cancelled job is not in the queue either.
        other = add_job(conn, workspace, source, owner, created_at=now + timedelta(seconds=5))
        check("a later queue member starts behind", position_of(conn, other), 0)
        conn.execute("UPDATE xoclip.jobs SET status = 'cancelled' WHERE id = %s", (other,))
        conn.commit()
        check("a cancelled job leaves the queue", position_of(conn, other), None)

        # ---- the API reports it: a waiting job carries a number, a started one carries none
        waiting = add_job(conn, workspace, source, owner, created_at=now + timedelta(seconds=9))
        row = jobs.for_member(conn, workspace, waiting, owner)
        check("the job read carries the place", _view(row)["pos_in_queue"], 0)
        check("a queued row has an integer place", type(_view(row)["pos_in_queue"]).__name__, "int")

        conn.execute("UPDATE xoclip.jobs SET status = 'running' WHERE id = %s", (waiting,))
        conn.execute("UPDATE xoclip.job_attempts SET status = 'running' WHERE job_id = %s", (waiting,))
        conn.commit()
        row = jobs.for_member(conn, workspace, waiting, owner)
        check("a running job reports no place through the API", _view(row)["pos_in_queue"], None)

    print()
    if fails:
        print(f"{len(fails)} failed")
        raise SystemExit(1)
    print("ALL PASSED")


if __name__ == "__main__":
    main()
