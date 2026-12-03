"""Hosted worker leases and engine adapter against disposable PostgreSQL."""

import os
import shutil
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

sys.path.insert(0, ".")
from saas.data import attempts, jobs, workspaces
from saas.events import emit
from saas.workers.runner import run_attempt


def main():
    database_url = os.environ["XOCLIP_HOSTED_DATABASE_URL"]
    user = uuid4()

    def transaction(operation, *args, **kwargs):
        with workspaces.open_database(database_url) as conn:
            return operation(conn, *args, **kwargs)

    def seed(conn, size, source_seconds=None):
        workspace = workspaces.ensure_personal(conn, user)["id"]
        source = uuid4()
        conn.execute(
            """INSERT INTO xoclip.upload_sessions
            (id, workspace_id, created_by, filename, size_bytes, object_key, multipart_id, status, object_etag)
            VALUES (%s, %s, %s, 'fixture.mp4', %s, %s, 'fixture', 'ready', '"saved-etag"')""",
            (source, workspace, user, size, str(source)),
        )
        return jobs.create(conn, workspace, source, user, uuid4(), source_seconds)

    def expire(claim):
        with workspaces.open_database(database_url) as conn:
            conn.execute("UPDATE xoclip.job_attempts SET lease_expires_at = clock_timestamp() - interval '1 second'"
                         " WHERE id = %s", (claim.attempt_id,))

    def get(job):
        return transaction(jobs.for_member, job["workspace_id"], job["id"], user)

    def expect_lost(operation, *args, **kwargs):
        try:
            transaction(operation, *args, **kwargs)
        except attempts.LeaseLost:
            return
        raise AssertionError("an expired worker could still mutate the job")

    original = transaction(seed, 100)
    with ThreadPoolExecutor(max_workers=4) as threads:
        contenders = list(threads.map(
            lambda _: transaction(attempts.claim, original["id"], original["attempt_id"], lease_seconds=120),
            range(4),
        ))
    live, = [claim for claim in contenders if claim is not None]
    transaction(attempts.heartbeat, live, lease_seconds=120)
    transaction(attempts.checkpoint, live, "Transcribing", 0.4, {"blocks": 1})
    assert get(original)["progress"] == 0.4 and get(original)["stage"] == "Transcribing"
    print("PASS one concurrent claim wins and stores live progress")

    expire(live)
    expect_lost(attempts.heartbeat, live, lease_seconds=120)
    assert transaction(attempts.recover_expired, limit=10) == 1
    replacement, = [row for row in transaction(jobs.pending_attempts, limit=100) if row["job_id"] == original["id"]]
    assert replacement["attempt_id"] != live.attempt_id
    fresh = transaction(attempts.claim, original["id"], replacement["attempt_id"], lease_seconds=120)
    expect_lost(attempts.checkpoint, live, "stale", 1.0, {"blocks": 999})
    expect_lost(attempts.finish, live, "done", "stale")
    assert get(original)["stage"] != "stale"
    expire(fresh)
    assert transaction(attempts.recover_expired, limit=10) == 1
    last, = [row for row in transaction(jobs.pending_attempts, limit=100) if row["job_id"] == original["id"]]
    expire(transaction(attempts.claim, original["id"], last["attempt_id"], lease_seconds=120))
    assert transaction(attempts.recover_expired, limit=10) == 1
    assert get(original)["status"] == "failed"
    print("PASS expired claims are replaced, stale writes fail, and retries stop at attempt three")

    cancelled = transaction(seed, 100)
    claim = transaction(attempts.claim, cancelled["id"], cancelled["attempt_id"], lease_seconds=120)
    with workspaces.open_database(database_url) as conn:
        jobs.for_member(conn, cancelled["workspace_id"], cancelled["id"], user, lock=True)
        jobs.request_cancel(conn, cancelled["id"], queued=False)
    try:
        transaction(attempts.heartbeat, claim, lease_seconds=120)
    except attempts.CancellationRequested:
        pass
    else:
        raise AssertionError("worker did not receive cancellation")
    assert transaction(attempts.finish, claim, "done", "Rendered") == "cancelled"
    abandoned = transaction(seed, 100)
    claim = transaction(attempts.claim, abandoned["id"], abandoned["attempt_id"], lease_seconds=120)
    with workspaces.open_database(database_url) as conn:
        jobs.for_member(conn, abandoned["workspace_id"], abandoned["id"], user, lock=True)
        jobs.request_cancel(conn, abandoned["id"], queued=False)
    expire(claim)
    assert transaction(attempts.recover_expired, limit=10) == 1
    assert get(abandoned)["status"] == "cancelled"
    print("PASS cancellation wins over a late success and an expired cancelled claim is not retried")

    media = os.environ.get("XOCLIP_WORKER_TEST_MEDIA")
    source_file = Path(media) if media else None
    prepared = transaction(seed, source_file.stat().st_size if source_file else 100)
    observed = []

    class StoreFixture:
        def stage(self, key, etag, size, path, check_active):
            assert key == str(prepared["source_id"]) and etag == '"saved-etag"'
            check_active()
            if source_file:
                assert size == source_file.stat().st_size
                shutil.copyfile(source_file, path)
            else:
                assert size == 100
                path.write_bytes(b"a" * size)

        def put_artifact(self, key, path):
            assert f"/{prepared['attempt_id']}/" in key
            return '"artifact-etag"', path.stat().st_size

    def fake_engine(state, *, update, checkpoint, log, clip_ready, report_selection=None):
        from studio import ctx, usage
        assert ctx.uid() == str(prepared["workspace_id"])
        assert Path(state["source"]["path"]).stat().st_size == 100
        usage.record(100, 30, "Video: finding clips")
        if report_selection:
            report_selection(block=1, model="fixture-model", accepted=1, queued=1, ai_proposed=2,
                             rejected={"overlap": 1})
        state["ai"] = {"model": "fixture-model", "tokens": 130, "note": ""}
        update(state, status="running", stage="Writing the transcript", progress=0.4, done_blocks=1)
        path = Path(state["dir"]) / "clips" / "sample.mp4"
        path.write_bytes(b"fixture")
        path.with_suffix(".jpg").write_bytes(b"cover")
        clip = {"id": "sample", "file": path.name, "status": "done", "title": "Sample", "start": 0.0, "end": 1.0}
        state["clips"] = [clip]
        checkpoint(state)
        clip_ready(state, clip)
        update(state, status="done", stage="Done", progress=1.0)

    def verify_rendered(claim, directory, clips):
        path = directory / "clips" / clips[0]["file"]
        assert path.is_file()
        if source_file:
            probe = subprocess.run(
                ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height",
                 "-of", "csv=p=0", str(path)], capture_output=True, text=True, check=True, timeout=15,
            )
            assert probe.stdout.strip() == "1080,1920"
            subprocess.run(["ffmpeg", "-v", "error", "-xerror", "-i", str(path), "-f", "null", "-"],
                           check=True, timeout=30)
        observed.append(path)

    from studio import recorded

    with (patch("saas.workers.runner.emit", wraps=emit) as events,
          patch.object(recorded, "run", wraps=recorded.run if source_file else fake_engine)):
        outcome = run_attempt(database_url, StoreFixture(), prepared["id"], prepared["attempt_id"],
                              rendered=verify_rendered)
    if not source_file:
        ai_events = {call.args[0]: call.kwargs for call in events.call_args_list if call.args[0].startswith("ai.")}
        reported = ai_events["ai.call_completed"]
        assert reported["job_id"] == prepared["id"] and reported["attempt_id"] == prepared["attempt_id"]
        assert (reported["tokens_in"], reported["tokens_out"]) == (100, 30)
        block = ai_events["ai.selection_block"]
        assert block["job_id"] == prepared["id"] and block["attempt_id"] == prepared["attempt_id"]
        assert block["ai_proposed"] == 2 and block["rejected"] == {"overlap": 1}
        event_names = [call.args[0] for call in events.call_args_list]
        assert event_names.index("ai.selection_block") < event_names.index("delivery.published")
        selection = ai_events["ai.selection_finished"]
        assert selection["model"] == "fixture-model" and selection["selection_tokens"] == 130
        assert selection["loudness_only"] is False
        print("PASS AI selection and usage events correlate with the hosted job and attempt")
    assert outcome == {"status": "done", "clips_rendered": 1}
    assert observed and not observed[0].exists()
    assert get(prepared)["progress"] == 1
    with workspaces.open_database(database_url) as conn:
        saved = conn.execute("SELECT checkpoint FROM xoclip.job_attempts WHERE id = %s",
                             (prepared["attempt_id"],)).fetchone()
    assert saved["checkpoint"] == {"blocks": 1, "clips_rendered": 1}
    print("PASS source staging, workspace engine context, durable checkpoint, and scratch cleanup"
          + (" with a decoded render" if source_file else ""))


    from saas.workers.dispatch import dispatch_recorded, recover_recorded

    # Earlier CI scripts leave synthetic jobs queued in the shared disposable database.
    with workspaces.open_database(database_url) as conn:
        conn.execute("UPDATE xoclip.job_attempts SET dispatch_after = now() + interval '1 hour' WHERE status = 'queued'")
    pending = transaction(seed, 100, 30)
    cancelled = transaction(seed, 100)
    transaction(jobs.request_cancel, cancelled["id"], queued=True)
    target = (pending["id"], pending["attempt_id"])

    def timeout(*_args):
        raise TimeoutError("fixture")

    assert not dispatch_recorded(database_url, timeout, *target)
    assert recover_recorded(database_url, lambda *_: None)["dispatched"] == 0
    with workspaces.open_database(database_url) as conn:
        conn.execute("UPDATE xoclip.job_attempts SET dispatch_after = now() WHERE id = %s", (target[1],))

    sent = []
    with ThreadPoolExecutor(max_workers=2) as threads:
        list(threads.map(lambda _: recover_recorded(database_url, lambda *ids: sent.append(ids)), range(2)))
    assert sent == [target], sent
    assert recover_recorded(database_url, lambda *_: None)["dispatched"] == 0

    recovered = transaction(attempts.claim, *target, lease_seconds=120)
    assert recovered is not None
    assert transaction(attempts.claim, *target, lease_seconds=120) is None
    expire(recovered)
    sent.clear()
    result = recover_recorded(database_url, lambda *ids: sent.append(ids))
    assert result == {"recovered": 1, "dispatched": 1}
    replacement, = sent
    assert replacement[0] == target[0] and replacement[1] != target[1]
    assert transaction(attempts.claim, *target, lease_seconds=120) is None
    source_file = None
    prepared = {**pending, "attempt_id": replacement[1]}
    assert run_attempt(database_url, StoreFixture(), *replacement, engine=fake_engine)["status"] == "done"
    assert run_attempt(database_url, StoreFixture(), *replacement, engine=fake_engine)["status"] == "skipped"
    with workspaces.open_database(database_url) as conn:
        output = conn.execute(
            """SELECT count(*) AS clips FROM xoclip.clip_artifacts c
            JOIN xoclip.job_attempts a ON a.id = c.attempt_id WHERE a.job_id = %s""", (target[0],),
        ).fetchone()
        assert output["clips"] == 1
        assert jobs.processing_usage(conn, user)["used_seconds"] == 30
    print("PASS dispatch retry, overlapping recovery, cancellation, replacement and one publication/charge")


if __name__ == "__main__":
    main()
