"""Private clip publication and access against PostgreSQL."""
import json
import logging
import os
import sys
import time
from concurrent.futures import ThreadPoolExecutor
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
        path.write_bytes(self.objects.get(key, b"source"))

    def put_artifact(self, key, path):
        data = path.read_bytes()
        if key not in self.objects:
            self.objects[key] = data
            self.puts += 1
            if self.puts == 1:
                raise StorageUnavailable  # R2 committed the first object but the response was lost.
        assert self.objects[key] == data
        return '"verified-etag"', len(data)

    def sign_source_preview(self, key, expires):
        assert expires == 300
        return "https://example.test/source.mp4"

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
                      "selection_model": "fixture-model", "selection_prompt": "recorded-fixture",
                      "description": "Post body", "hashtags": ["sample"], "style": "bounce", "layout": "blur", "start": float(i), "end": float(i + 8)})
    update(state, status="done", stage="Done", progress=1.0, clips=clips)


def check_remake_requests(client, workspace, other_workspace, job_id, other_headers, original, database_url, storage, user):
    base = f"/v1/workspaces/{workspace}/jobs/{job_id}/clips"
    path = base + "/clip01/remakes"
    edit = {"start": 1.24, "end": 6.25, "style": "clean", "captions": False}
    key = {"Idempotency-Key": str(uuid4())}
    assert client.post(path, headers=key, json={**edit, "start": -1}).status_code == 422
    assert client.post(path, headers=key, json={**edit, "end": 12}).status_code == 422
    queued = client.post(path, headers=key, json=edit)
    assert queued.status_code == 202, queued.text
    revision = queued.json()
    assert revision["status"] == "queued" and revision["clip_id"] == "clip01"
    assert queued.headers["cache-control"] == "no-store"
    assert client.get("/v1/me/processing-usage").json()["used_seconds"] == 15
    assert client.get("/v1/me/processing-usage", headers=other_headers).json()["used_seconds"] == 0
    assert client.post(path, headers=key, json={**edit, "start": "1.240"}).json() == revision
    assert client.post(path, headers=key, json={**edit, "end": 7}).status_code == 409
    assert client.post(path, headers={"Idempotency-Key": str(uuid4())}, json=edit).status_code == 409
    daily = client.post(base + "/clip02/remakes", headers={"Idempotency-Key": str(uuid4())}, json=edit)
    assert daily.status_code == 429 and int(daily.headers["retry-after"]) > 0
    status_path = f"{path}/{revision['id']}"
    assert client.get(status_path).json() == revision
    assert client.get(status_path, headers=other_headers).status_code == 404
    assert client.get(status_path.replace(workspace, other_workspace), headers=other_headers).status_code == 404
    assert client.get(status_path.replace("clip01", "clip02")).status_code == 404
    details = base + "/clip01/details"
    assert client.patch(details, json={"title": "Metadata edit", "description": ""}).status_code == 409
    assert client.delete(base + "/clip01").status_code == 409
    assert client.get(base + "/clip01/links").json() == original
    assert client.get("/v1/me/processing-usage").json()["used_seconds"] == 15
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
    assert client.get("/v1/me/processing-usage").json()["used_seconds"] == 15
    assert client.post(path, headers=key, json=edit).json()["status"] == "failed"
    assert client.get(base).json()[0]["end"] == 9
    assert client.get(base + "/clip01/links").json() == original

    # Start another revision directly to exercise delivery after the pilot's daily cap is exhausted.
    from saas.data import remakes
    with workspaces.open_database(database_url) as conn:
        attempt = conn.execute("SELECT id FROM xoclip.job_attempts WHERE job_id = %s", (job_id,)).fetchone()["id"]
        next_revision = remakes.create(conn, workspace, attempt, "clip01", user, uuid4(), edit)
    missed = set()

    def lose_delivery_response(key, path):
        result = put_artifact(key, path)
        if key not in missed:
            missed.add(key)
            raise StorageUnavailable
        return result

    with patch.object(storage, "put_artifact", side_effect=lose_delivery_response) as delivery:
        assert run_remake(database_url, storage, next_revision["id"], renderer=replacement) == "done"
        assert delivery.call_count == 4 and len(missed) == 2
    assert run_remake(database_url, storage, next_revision["id"], renderer=replacement) == "skipped"
    assert client.get(path + "/" + str(next_revision["id"])).json()["status"] == "done"
    updated = client.get(base).json()[0]
    assert (updated["id"], updated["end"], updated["title"]) == ("clip01", 6.25, "Replacement")
    client.get(base + "/clip01/links")
    assert f"/remakes/{next_revision['id']}/" in storage.signatures[-1][0]
    edited_links = client.get(base + "/clip01/links").json()
    assert client.patch(details, json={"title": "Private edit", "description": ""}, headers=other_headers).status_code == 404
    assert client.patch(details, json={"title": "  ", "description": ""}).status_code == 422
    assert client.patch(details, json={"end": 7}).status_code == 422
    saved = client.patch(details, json={"title": "  Metadata edit  ", "description": ""})
    assert saved.status_code == 200 and saved.headers["cache-control"] == "no-store"
    assert saved.json() == {"title": "Metadata edit", "description": ""}
    current = client.get(base).json()[0]
    assert (current["title"], current["description"], current["end"]) == ("Metadata edit", "", 6.25)
    assert client.get(base + "/clip01/links").json() == edited_links
    assert client.get("/v1/me/processing-usage").json()["used_seconds"] == 15
    print("PASS remake delivery keeps the old clip on cover failure and publishes both files on success")
    print("PASS remake validation, replay, quota and isolation preserve the original clip links")


def check_remake_account_limit(client, database_url, regular_user, admin_user):
    with workspaces.open_database(database_url) as conn:
        paths = []
        for index in range(2):
            workspace = workspaces.ensure_personal(conn, uuid4())["id"]
            for account in (regular_user, admin_user):
                conn.execute("INSERT INTO xoclip.workspace_members VALUES (%s, %s, 'member')", (workspace, account))
            source = conn.execute(
                """INSERT INTO xoclip.upload_sessions
                   (id, workspace_id, created_by, filename, size_bytes, object_key, multipart_id, status, object_etag, source_seconds)
                   VALUES (%s, %s, %s, 'fixture.mp4', 100, %s, 'fixture', 'ready', 'etag', 10) RETURNING id""",
                (uuid4(), workspace, regular_user, str(uuid4())),
            ).fetchone()["id"]
            job = jobs.create(conn, workspace, source, regular_user, uuid4(), 9 if index == 0 else None)
            claim = attempts.claim(conn, job["id"], job["attempt_id"], lease_seconds=120)
            attempts.finish(conn, claim, "done", "Ready", artifacts=[{
                "id": "clip01", "key": f"{source}.mp4", "etag": "etag", "size": 1,
                "title": "Original", "start": 1, "end": 7,
            }])
            paths.append(f"/v1/workspaces/{workspace}/jobs/{job['id']}/clips/clip01/remakes")
        conn.execute(
            "INSERT INTO xoclip.remake_usage VALUES (%s, %s, 180, date_trunc('day', now(), 'UTC') - interval '1 second')",
            (uuid4(), regular_user),
        )

    def submit(path, bearer="limited"):
        return client.post(path, json={"start": "1.24", "end": "6.25"},
                           headers={"Authorization": f"Bearer {bearer}", "Idempotency-Key": str(uuid4())})

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(submit, paths))
    assert sorted(result.status_code for result in results) == [202, 429]
    denied = next(result for result in results if result.status_code == 429)
    assert "remaining processing time" in denied.json()["detail"] and int(denied.headers["retry-after"]) > 0
    assert client.get("/v1/me/processing-usage", headers={"Authorization": "Bearer limited"}).json()["remaining_seconds"] == 0
    winner = next(result for result in results if result.status_code == 202)
    with workspaces.open_database(database_url) as conn:
        reservation = conn.execute("SELECT seconds FROM xoclip.remake_usage WHERE remake_id = %s",
                                   (winner.json()["id"],)).fetchone()
        assert reservation["seconds"] == 6
    loser_path = paths[results.index(denied)]
    assert submit(loser_path, "admin").status_code == 202
    admin = client.get("/v1/me/processing-usage", headers={"Authorization": "Bearer admin"}).json()
    assert admin["remaining_seconds"] is None and admin["used_seconds"] == 6
    print("PASS concurrent remakes share the account allowance across workspaces and the verified admin is exempt")


def check_saved_library(client, workspace, other_workspace, job_id, other_headers, conn):
    base = f"/v1/workspaces/{workspace}"
    assert client.get(base + "/library").json() == {"favourites": [], "collections": []}
    video_key = f"j:{job_id}"
    clip_key = f"c:{job_id}.clip01"
    favourite = f"{base}/favourites/job/{job_id}"
    for _ in range(2):
        assert client.put(favourite).json()["favourites"] == [video_key]
    bootstrap = client.get("/v1/me/bootstrap", params={"job_id": job_id})
    assert bootstrap.status_code == 200 and bootstrap.json()["favourites"] == [video_key]
    detail = bootstrap.json()["detail"]
    assert detail["job"]["id"] == job_id
    assert [clip["id"] for clip in detail["clips"]] == ["clip01", "clip02"]
    assert all("/preview/" in clip["preview_url"] and clip["preview_expires_at"] > time.time()
               and "object_key" not in clip for clip in detail["clips"])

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
    first, second, limited, admin = (uuid4() for _ in range(4))
    settings = Settings(os.environ["XOCLIP_HOSTED_DATABASE_URL"], "https://auth.example.test", "sb_publishable_test", max_daily_jobs_per_workspace=1, max_daily_source_seconds=15,
                        operator_emails=frozenset({"admin@example.test"}), job_quota_exempt_email="admin@example.test")
    storage = StorageFixture()
    events = []

    class Capture(logging.Handler):
        def emit(self, record):
            events.append(json.loads(record.getMessage()))

    logging.getLogger("saas.events").addHandler(Capture())

    def supabase(request):
        token = request.headers["authorization"].removeprefix("Bearer ")
        user_id = {"first": first, "second": second, "limited": limited, "admin": admin}[token]
        return httpx.Response(200, json={"id": str(user_id), "role": "authenticated",
                                         "email": f"{token}@example.test", "email_confirmed_at": "2026-01-01",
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
        creator_url = f"/v1/workspaces/{workspace}/creators"
        profile = client.post(creator_url, json={"name": "Fixture", "defaults": {"style": "clean", "max_clips": 4}}).json()
        admitted = client.post(f"/v1/workspaces/{workspace}/jobs", headers={"Idempotency-Key": str(uuid4())},
                               json={"source_id": str(source_id), "creator_id": profile["id"], "options": {"max_clips": 2}})
        assert admitted.status_code == 202, admitted.text
        job = admitted.json()
        assert job["creator_id"] == profile["id"]
        assert job["clip_options"]["style"] == "clean" and job["clip_options"]["max_clips"] == 2
        assert client.get(f"/v1/workspaces/{workspace}/jobs", params={"creator_id": profile["id"]}).json()[0]["id"] == job["id"]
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

        def creator_engine(state, **callbacks):
            assert state["options"]["style"] == "clean" and state["options"]["max_clips"] == 2, state
            return engine(state, **callbacks)

        assert client.get(f"/v1/workspaces/{workspace}/jobs", params={"creator_id": str(uuid4())}).json() == []
        result = run_attempt(settings.database_url, storage, job["id"], job["attempt_id"], engine=creator_engine)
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
        cards = detail.json()["clips"]
        assert [card["id"] for card in cards] == ["clip01", "clip02"]
        assert all("/preview/" in card["preview_url"] and card["preview_expires_at"] > time.time() for card in cards)
        assert all("object_key" not in card and "download_url" not in card for card in cards)
        assert len(storage.signatures) == 2
        assert client.get(detail_path, headers=other_headers).status_code == 404
        assert client.get(detail_path.replace(workspace, other_workspace), headers=other_headers).status_code == 404
        print("PASS project detail signs private previews only after workspace authorization")

        signed = client.get(prefix + "/clip01/links")
        assert signed.status_code == 200 and signed.headers["cache-control"] == "no-store"
        assert signed.json()["expires_in"] == 300
        assert "/preview/" in signed.json()["preview_url"] and "/download/" in signed.json()["download_url"]
        foreign_prefix = f"/v1/workspaces/{other_workspace}/jobs/{job['id']}/clips"
        for path in (prefix, prefix + "/clip01/links", foreign_prefix + "/clip01/links"):
            assert client.get(path, headers=other_headers).status_code == 404
        assert len(storage.signatures) == 4
        print("PASS a lost delivery response leaves one MP4 and one JPEG per clip and only the owner workspace can get links")

        check_remake_requests(client, workspace, other_workspace, job["id"], other_headers,
                              signed.json(), settings.database_url, storage, first)

        choice_path = prefix.removesuffix("/clips") + "/clip-choices"
        assert [c["recommendation_rank"] for c in clips] == [1, 2]
        shown = {"clip_id": "clip01", "media_revision": clips[0]["media_revision"],
                 "kind": "impression", "surface": "grid", "position": 1, "sort": "score",
                 "filters": {"score": "80"}}
        assert client.post(choice_path, headers=other_headers, json=[shown]).status_code == 404
        assert client.post(choice_path, json=[shown | {"clip_id": "unknown"}, shown]).status_code == 404
        assert client.post(choice_path, json=[shown | {"actor": str(first)}]).status_code == 422
        assert client.post(choice_path, json=[shown | {"position": 0}]).status_code == 422
        # A previous revision is never attributed to the newly rendered media.
        assert client.post(choice_path, json=[shown]).status_code == 409
        revised, original = client.get(prefix).json()
        assert revised["media_revision"] != clips[0]["media_revision"] and revised["recommendation_rank"] == 1
        shown |= {"media_revision": revised["media_revision"]}
        choice = shown | {"kind": "download_requested", "surface": "dialog"}
        assert client.post(choice_path, json=[shown, choice, choice]).status_code == 204
        assert client.post(choice_path, json=[shown, choice | {"position": 2}]).status_code == 204
        assert client.post(choice_path, json=[shown | {"position": 2}, shown | {"clip_id": original["id"],
                           "media_revision": original["media_revision"]}]).status_code == 204
        with workspaces.open_database(settings.database_url) as conn:
            observed = conn.execute("""SELECT kind, position, recommendation_rank, score, model, prompt_version,
                              is_remake, user_id FROM xoclip.clip_choice_events WHERE job_id = %s
                              ORDER BY kind, position, recommendation_rank""", (job["id"],)).fetchall()
        assert len(observed) == 4 and all(e["user_id"] == first for e in observed)
        assert observed[0] == {"kind": "download_requested", "position": 1, "recommendation_rank": 1,
                               "score": 84, "model": "fixture-model", "prompt_version": "recorded-fixture",
                               "is_remake": True, "user_id": first}
        assert any(e["recommendation_rank"] == 2 and not e["is_remake"] for e in observed)
        assert client.get("/openapi.json").json()["paths"][
            "/v1/workspaces/{workspace_id}/jobs/{job_id}/clip-choices"]["post"]["security"]
        print("PASS clip choices are private, deduplicated and attributed to their original rank and media revision")

        check_remake_account_limit(client, settings.database_url, limited, admin)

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

        def transcript_only(state, *, update, **callbacks):
            words = [{"w": "Private", "s": 0.25, "e": 0.6}, {"w": "payoff.", "s": 0.7, "e": 1.1}]
            (Path(state["dir"]) / "words.json").write_text(json.dumps(words))
            update(state, status="done", stage="Done", progress=1.0, done_blocks=1, clips=[])

        recorded = transaction(seed, workspace, first)
        transcript_path = f"/v1/workspaces/{workspace}/jobs/{recorded['id']}/transcript"
        assert client.get(transcript_path).status_code == 404
        assert run_attempt(settings.database_url, storage, recorded["id"], recorded["attempt_id"],
                           engine=transcript_only) == {"status": "done", "clips_rendered": 0}
        transcript = client.get(transcript_path)
        assert transcript.status_code == 200 and transcript.headers["cache-control"] == "no-store"
        assert transcript.json()["words"][1] == {"w": "payoff.", "s": 0.7, "e": 1.1}
        assert transcript.json()["coverage_end"] == 1.1 and transcript.json()["word_count"] == 2
        assert client.get(transcript_path, headers={"Authorization": "Bearer limited"}).status_code == 404
        assert client.get(f"/v1/workspaces/{workspace}/jobs/{legacy['id']}/transcript").status_code == 404
        assert "Private" not in json.dumps(events) and "payoff." not in json.dumps(events)
        assert client.delete(transcript_path.removesuffix("/transcript")).status_code == 200
        assert client.get(transcript_path).status_code == 404
        print("PASS a zero-clip job saves a private timestamped transcript and deleted jobs lose access")

        clip_delete = prefix + "/clip01"
        favourite = f"/v1/workspaces/{workspace}/favourites/clip/{job['id']}.clip01"
        assert client.put(favourite).status_code == 200
        assert client.delete(clip_delete, headers=other_headers).status_code == 404
        for _ in range(2):
            assert client.delete(clip_delete).json() == {"deleted": True}
        assert client.get(clip_delete + "/links").status_code == 404
        assert client.get(clip_delete + "/remakes").status_code == 404
        assert client.put(favourite).status_code == 404
        assert client.get(f"/v1/workspaces/{workspace}/library").json()["favourites"] == []
        assert [clip["id"] for clip in client.get(prefix).json()] == ["clip02"]
        assert client.get("/v1/me/processing-usage").json()["used_seconds"] == 15
        print("PASS deleting a clip preserves sibling clips and processing usage")

        video_delete = detail_path.removesuffix("/detail")
        assert client.delete(video_delete, headers=other_headers).status_code == 404
        assert client.put(f"/v1/workspaces/{workspace}/favourites/job/{job['id']}").status_code == 200
        for _ in range(2):
            assert client.delete(video_delete).json() == {"deleted": True}
        assert client.get(detail_path).status_code == 404
        assert client.get(prefix + "/clip02/links").status_code == 404
        assert str(job["id"]) not in {row["id"] for row in client.get(f"/v1/workspaces/{workspace}/jobs").json()}
        assert client.get("/v1/me/processing-usage").json()["used_seconds"] == 15
        assert client.get(f"/v1/workspaces/{workspace}/library").json()["favourites"] == []
        print("PASS video deletion hides the project and its clips while retaining usage")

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
