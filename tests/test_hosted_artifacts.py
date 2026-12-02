"""Private clip publication and access against PostgreSQL."""
import json
import logging
import os
import sys
from pathlib import Path
from uuid import uuid4

import httpx
from fastapi.testclient import TestClient

sys.path.insert(0, ".")
from saas.api.app import create_app
from saas.api.settings import Settings
from saas.data import attempts, jobs, workspaces
from saas.storage.r2 import StorageUnavailable
from saas.workers.runner import run_attempt


class StorageFixture:
    def __init__(self):
        self.objects = {}
        self.puts = 0
        self.signatures = []
        self.fail_stage = False

    def stage(self, key, etag, size, path, check_active):
        if self.fail_stage:
            raise StorageUnavailable
        path.write_bytes(b"source")

    def put_artifact(self, key, path):
        data = path.read_bytes()
        if key not in self.objects:
            self.objects[key] = data
            self.puts += 1
            if self.puts == 1:
                raise StorageUnavailable  # R2 committed the first object but the response was lost.
        assert self.objects[key] == data
        return '"verified-etag"', len(data)

    def sign_thumbnail(self, key, expires):
        assert key in self.objects and key.endswith(".jpg")
        return "https://example.test/cover.jpg"

    def sign_artifact(self, key, clip_id, *, download, expires):
        assert key in self.objects and expires == 300
        self.signatures.append((key, download))
        mode = "download" if download else "preview"
        return f"https://example.test/{mode}/{clip_id}?private-signature=secret"


def engine(state, *, update, checkpoint, log, clip_ready):
    update(state, status="running", stage="Writing the transcript", progress=0.4, done_blocks=1)
    update(state, stage="Finishing the clips", progress=0.92)
    clips = []
    for i in (1, 2):
        clip_id = f"clip{i:02d}"
        path = Path(state["dir"]) / "clips" / f"{clip_id}.mp4"
        path.write_bytes(f"clip data {i}".encode())
        path.with_suffix(".jpg").write_bytes(b"cover")
        clips.append({"id": clip_id, "file": path.name, "status": "done",
                      "title": "private creator title", "score": 84, "reason": "Complete idea",
                      "description": "Post body", "hashtags": ["sample"], "style": "bounce", "layout": "blur", "start": float(i), "end": float(i + 8)})
    update(state, status="done", stage="Done", progress=1.0, clips=clips)


def check_remake_requests(client, workspace, other_workspace, job_id, other_headers, original, database_url, storage, user):
    base = f"/v1/workspaces/{workspace}/jobs/{job_id}/clips"
    path = base + "/clip01/remakes"
    edit = {"start": 1.25, "end": 6.25, "style": "clean", "captions": False}
    key = {"Idempotency-Key": str(uuid4())}
    assert client.post(path, headers=key, json={**edit, "start": -1}).status_code == 422
    assert client.post(path, headers=key, json={**edit, "end": 12}).status_code == 422
    queued = client.post(path, headers=key, json=edit)
    assert queued.status_code == 202, queued.text
    revision = queued.json()
    assert revision["status"] == "queued" and revision["clip_id"] == "clip01"
    assert queued.headers["cache-control"] == "no-store"
    assert client.post(path, headers=key, json={**edit, "start": "1.250"}).json() == revision
    assert client.post(path, headers=key, json={**edit, "end": 7}).status_code == 409
    assert client.post(path, headers={"Idempotency-Key": str(uuid4())}, json=edit).status_code == 409
    daily = client.post(base + "/clip02/remakes", headers={"Idempotency-Key": str(uuid4())}, json=edit)
    assert daily.status_code == 429 and int(daily.headers["retry-after"]) > 0
    status_path = f"{path}/{revision['id']}"
    assert client.get(status_path).json() == revision
    assert client.get(status_path, headers=other_headers).status_code == 404
    assert client.get(status_path.replace(workspace, other_workspace), headers=other_headers).status_code == 404
    assert client.get(status_path.replace("clip01", "clip02")).status_code == 404
    assert client.get(base + "/clip01/links").json() == original
    with workspaces.open_database(database_url) as conn:
        assert jobs.active_count(conn, workspace) == 1
    from saas.workers.remake_runner import run_remake

    def replacement(source, work, current, edit, *, check_active):
        assert source.read_bytes() == b"source"
        assert current["score"] == 84 and float(edit.end) == 6.25
        check_active()
        (work / "clips").mkdir(parents=True)
        for name in ("remake.mp4", "remake.jpg"):
            (work / "clips" / name).write_bytes(b"replacement")
        return {"file": "remake.mp4", "cover": "remake.jpg", "start": 1.25, "end": 6.25,
                "score": 84, "title": "Replacement", "style": "clean", "captions": False}

    from unittest.mock import patch
    put_artifact = storage.put_artifact

    def reject_cover(key, path):
        if key.endswith(".jpg"):
            raise StorageUnavailable
        return put_artifact(key, path)

    with patch.object(storage, "put_artifact", side_effect=reject_cover):
        assert run_remake(database_url, storage, revision["id"], renderer=replacement) == "failed"
    assert client.get(status_path).json()["status"] == "failed"
    assert client.get(base).json()[0]["end"] == 9
    assert client.get(base + "/clip01/links").json() == original

    # Start another revision directly to exercise delivery after the pilot's daily cap is exhausted.
    from saas.data import remakes
    with workspaces.open_database(database_url) as conn:
        attempt = conn.execute("SELECT id FROM xoclip.job_attempts WHERE job_id = %s", (job_id,)).fetchone()["id"]
        next_revision = remakes.create(conn, workspace, attempt, "clip01", user, uuid4(), edit)
    assert run_remake(database_url, storage, next_revision["id"], renderer=replacement) == "done"
    assert run_remake(database_url, storage, next_revision["id"], renderer=replacement) == "skipped"
    assert client.get(path + "/" + str(next_revision["id"])).json()["status"] == "done"
    updated = client.get(base).json()[0]
    assert (updated["id"], updated["end"], updated["title"]) == ("clip01", 6.25, "Replacement")
    client.get(base + "/clip01/links")
    assert f"/remakes/{next_revision['id']}/" in storage.signatures[-1][0]
    print("PASS remake delivery keeps the old clip on cover failure and publishes both files on success")
    print("PASS remake validation, replay, quota and isolation preserve the original clip links")


def check_saved_library(client, workspace, other_workspace, job_id, other_headers, conn):
    base = f"/v1/workspaces/{workspace}"
    assert client.get(base + "/library").json() == {"favourites": [], "collections": []}
    video_key = f"j:{job_id}"
    clip_key = f"c:{job_id}.clip01"
    favourite = f"{base}/favourites/job/{job_id}"
    for _ in range(2):
        assert client.put(favourite).json()["favourites"] == [video_key]
    assert client.put(f"{base}/favourites/clip/{job_id}.missing").status_code == 404
    assert client.put(f"/v1/workspaces/{other_workspace}/favourites/job/{job_id}", headers=other_headers).status_code == 404
    assert client.put(f"{base}/favourites/clip/invalid").status_code == 422

    created = client.post(base + "/collections", json={"name": "  Highlights  "})
    assert created.status_code == 201 and created.headers["cache-control"] == "no-store"
    collection = created.json()["collections"][0]
    assert collection["name"] == "Highlights" and collection["clips"] == []
    assert client.post(base + "/collections", json={"name": "highlights"}).status_code == 409
    collection_url = f"{base}/collections/{collection['id']}"
    clip_url = f"{collection_url}/items/clip/{job_id}.clip01"
    assert client.patch(collection_url, json={"name": "Best clips"}).json()["collections"][0]["name"] == "Best clips"
    for _ in range(2):
        assert client.put(clip_url).json()["collections"][0]["clips"] == [clip_key]
    video_url = f"{collection_url}/items/job/{job_id}"
    assert client.put(video_url).json()["collections"][0]["clips"] == [clip_key, video_key]

    conn.execute(
        "INSERT INTO xoclip.workspace_members (workspace_id, user_id, role) "
        "SELECT %s, personal_owner_id, 'member' FROM xoclip.workspaces WHERE id = %s",
        (workspace, other_workspace),
    )
    conn.commit()
    assert client.get(base + "/library", headers=other_headers).json() == {"favourites": [], "collections": []}
    assert client.put(clip_url, headers=other_headers).status_code == 404
    assert client.delete(collection_url, headers=other_headers).status_code == 404
    for _ in range(2):
        assert client.delete(clip_url).json()["collections"][0]["clips"] == [video_key]
    assert client.delete(collection_url).json() == {"favourites": [video_key], "collections": []}
    assert client.delete(favourite).json() == {"favourites": [], "collections": []}
    assert len(client.get(f"{base}/jobs/{job_id}/clips").json()) == 2
    print("PASS hosted library saves, retries, renames and removes media references with account and workspace isolation")


def main():
    first, second = uuid4(), uuid4()
    settings = Settings(os.environ["XOCLIP_HOSTED_DATABASE_URL"], "https://auth.example.test", "sb_publishable_test", max_daily_jobs_per_workspace=1)
    storage = StorageFixture()
    events = []

    class Capture(logging.Handler):
        def emit(self, record):
            events.append(json.loads(record.getMessage()))

    logging.getLogger("saas.events").addHandler(Capture())

    def supabase(request):
        user_id = first if request.headers["authorization"] == "Bearer first" else second
        return httpx.Response(200, json={"id": str(user_id), "role": "authenticated",
                                         "app_metadata": {"providers": ["google"]}})

    def transaction(operation, *args, **kwargs):
        with workspaces.open_database(settings.database_url) as conn:
            return operation(conn, *args, **kwargs)

    def seed_upload(conn, workspace, user, source_seconds=None):
        source = uuid4()
        conn.execute(
            """INSERT INTO xoclip.upload_sessions
            (id, workspace_id, created_by, filename, size_bytes, object_key, multipart_id, status, object_etag, source_seconds)
            VALUES (%s, %s, %s, 'fixture.mp4', 100, %s, 'fixture', 'ready', '"saved-etag"', %s)""",
            (source, workspace, user, str(source), source_seconds),
        )
        return source

    def seed(conn, workspace, user):
        return jobs.create(conn, workspace, seed_upload(conn, workspace, user), user, uuid4())

    with TestClient(create_app(settings, auth_transport=httpx.MockTransport(supabase), upload_store=storage)) as client:
        client.headers["Authorization"] = "Bearer first"
        other_headers = {"Authorization": "Bearer second"}
        workspace = client.post("/v1/workspaces/personal").json()["id"]
        other_workspace = client.post("/v1/workspaces/personal", headers=other_headers).json()["id"]
        source_id = transaction(seed_upload, workspace, first, 9)
        admitted = client.post(f"/v1/workspaces/{workspace}/jobs", headers={"Idempotency-Key": str(uuid4())},
                               json={"source_id": str(source_id)})
        assert admitted.status_code == 202, admitted.text
        job = admitted.json()
        with workspaces.open_database(settings.database_url) as conn:
            job["attempt_id"] = conn.execute("SELECT id FROM xoclip.job_attempts WHERE job_id = %s",
                                             (job["id"],)).fetchone()["id"]
        prefix = f"/v1/workspaces/{workspace}/jobs/{job['id']}/clips"
        detail_path = prefix.removesuffix("/clips") + "/detail"
        pending_detail = client.get(detail_path)
        assert pending_detail.status_code == 200 and pending_detail.json()["job"]["status"] == "queued"
        assert pending_detail.json()["clips"] == []
        assert client.get(prefix).json() == []
        assert client.get(prefix + "/clip01/links").status_code == 404

        result = run_attempt(settings.database_url, storage, job["id"], job["attempt_id"], engine=engine)
        assert result["status"] == "done" and result["clips_rendered"] == 2, result
        assert run_attempt(settings.database_url, storage, job["id"], job["attempt_id"], engine=engine)["status"] == "skipped"
        assert storage.puts == 4 and len(storage.objects) == 4
        clips = client.get(prefix).json()
        assert [c["id"] for c in clips] == ["clip01", "clip02"]
        assert clips[0]["score"] == 84 and clips[0]["reason"] == "Complete idea"
        assert clips[0]["thumbnail_url"].endswith("cover.jpg") and clips[0]["hashtags"] == ["sample"]
        assert clips[0]["description"] == "Post body" and (clips[0]["style"], clips[0]["layout"]) == ("bounce", "blur")
        assert all("object_key" not in c and "etag" not in c for c in clips)
        assert all(f"/{job['attempt_id']}/" in key for key in storage.objects)

        detail = client.get(detail_path)
        assert detail.status_code == 200 and detail.headers["cache-control"] == "no-store"
        assert detail.json()["job"]["id"] == job["id"] and detail.json()["job"]["status"] == "done"
        assert detail.json()["clips"] == clips and storage.signatures == []
        assert client.get(detail_path, headers=other_headers).status_code == 404
        assert client.get(detail_path.replace(workspace, other_workspace), headers=other_headers).status_code == 404
        print("PASS project detail returns private clip cards and status without issuing playback links")

        signed = client.get(prefix + "/clip01/links")
        assert signed.status_code == 200 and signed.headers["cache-control"] == "no-store"
        assert signed.json()["expires_in"] == 300
        assert "/preview/" in signed.json()["preview_url"] and "/download/" in signed.json()["download_url"]
        foreign_prefix = f"/v1/workspaces/{other_workspace}/jobs/{job['id']}/clips"
        for path in (prefix, prefix + "/clip01/links", foreign_prefix + "/clip01/links"):
            assert client.get(path, headers=other_headers).status_code == 404
        assert len(storage.signatures) == 2
        print("PASS a lost delivery response leaves one MP4 and one JPEG per clip and only the owner workspace can get links")

        check_remake_requests(client, workspace, other_workspace, job["id"], other_headers,
                              signed.json(), settings.database_url, storage, first)

        with workspaces.open_database(settings.database_url) as conn:
            check_saved_library(client, workspace, other_workspace, job["id"], other_headers, conn)

        assert {e["event"] for e in events if e["job_id"] == str(job["id"])} >= {
            "job.admitted", "job.claimed", "source.staging", "source.staged", "job.stage",
            "delivery.started", "delivery.retry", "clip.stored", "delivery.published", "job.finished",
            "clip.links_issued",
        }
        assert "private creator title" not in json.dumps(events) and "private-signature" not in json.dumps(events)
        assert all(e.get("attempt_id") == str(job["attempt_id"]) for e in events if e["job_id"] == str(job["id"]))
        print("PASS correlated logs show every delivery boundary without media titles or signed URLs")

        recent = client.get(f"/v1/workspaces/{workspace}/jobs").json()[0]
        assert recent["thumbnail_url"] == clips[0]["thumbnail_url"] and recent["clip_count"] == 2
        legacy = transaction(seed, workspace, first)
        claim = transaction(attempts.claim, legacy["id"], legacy["attempt_id"], lease_seconds=120)
        transaction(attempts.finish, claim, "done", "Ready", artifacts=[{
            "id": "legacy", "key": "legacy.mp4", "etag": '"legacy"', "size": 1,
            "title": "Original title", "start": 1, "end": 8,
        }])
        old = client.get(f"/v1/workspaces/{workspace}/jobs/{legacy['id']}/clips").json()[0]
        assert old["title"] == "Original title" and old["thumbnail_url"] is None and old["score"] is None
        print("PASS library covers and clip counts round-trip, and legacy metadata remains unknown")

        failed = transaction(seed, workspace, first)
        storage.fail_stage = True
        assert run_attempt(settings.database_url, storage, failed["id"], failed["attempt_id"], engine=engine)["status"] == "failed"
        assert client.get(f"/v1/workspaces/{workspace}/jobs/{failed['id']}/clips").json() == []
        assert any(e["event"] == "job.failed" and e["stage"] == "staging" for e in events)
        print("PASS a staging failure logs its stage and leaves no visible output")

        expired = transaction(seed, workspace, first)
        claim = transaction(attempts.claim, expired["id"], expired["attempt_id"], lease_seconds=120)
        with workspaces.open_database(settings.database_url) as conn:
            conn.execute("UPDATE xoclip.job_attempts SET lease_expires_at = clock_timestamp() - interval '1 second'"
                         " WHERE id = %s", (claim.attempt_id,))
        try:
            transaction(attempts.finish, claim, "done", "Done", artifacts=[{
                "id": "stale", "key": "stale.mp4", "etag": '"stale"', "size": 1,
                "title": "Stale", "start": 0.0, "end": 1.0,
            }])
        except attempts.LeaseLost:
            pass
        else:
            raise AssertionError("an expired worker published a stale artifact")
        assert client.get(f"/v1/workspaces/{workspace}/jobs/{expired['id']}/clips").json() == []
        transaction(attempts.recover_expired, limit=1)

        cancelled = transaction(seed, workspace, first)
        claim = transaction(attempts.claim, cancelled["id"], cancelled["attempt_id"], lease_seconds=120)
        assert client.post(f"/v1/workspaces/{workspace}/jobs/{cancelled['id']}/cancel").status_code == 200
        artifact = {"id": "cancelled", "key": "cancelled.mp4", "etag": '"cancelled"', "size": 1,
                    "title": "Cancelled", "start": 0.0, "end": 1.0}
        assert transaction(attempts.finish, claim, "done", "Done", artifacts=[artifact]) == "cancelled"
        assert client.get(f"/v1/workspaces/{workspace}/jobs/{cancelled['id']}/clips").json() == []
        print("PASS expired and cancelled attempts cannot commit visible artifacts")


if __name__ == "__main__":
    main()
