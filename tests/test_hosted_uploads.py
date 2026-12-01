"""Hosted multipart upload checks against PostgreSQL and an object storage fixture."""

import os
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4

import httpx
from botocore.stub import Stubber
from botocore.response import StreamingBody
from fastapi.testclient import TestClient

sys.path.insert(0, ".")
from saas.api.app import create_app
from saas.api.settings import Settings
from saas.storage.media import has_mp4_header, probe_mp4
from saas.storage.r2 import R2Store, StorageUnavailable

PART = 16 * 1024 * 1024


class StorageFixture:
    def __init__(self):
        self.open = {}
        self.objects = {}
        self.completions = 0
        self.fail_after_completion = False

    def begin(self, key, upload_id):
        self.open[key] = {"parts": [], "upload_id": str(upload_id)}
        return f"multipart-{upload_id}"

    def sign_part(self, key, multipart_id, number, length, expires):
        assert multipart_id == f"multipart-{self.open[key]['upload_id']}"
        assert 0 < expires <= 900
        return f"https://upload.example.test/{key}?part={number}&length={length}"

    def parts(self, key, multipart_id):
        return self.open[key]["parts"]

    def head(self, key):
        return self.objects.get(key)

    def complete(self, key, multipart_id, parts):
        self.completions += 1
        self.objects[key] = {"size": sum(part["Size"] for part in parts),
                             "upload_id": self.open[key]["upload_id"], "etag": '"object"', "valid": True}
        del self.open[key]
        if self.fail_after_completion:
            raise StorageUnavailable

    def video_seconds(self, key, etag):
        assert self.objects[key]["etag"] == etag
        return 360 if self.objects[key]["valid"] else None

    def delete(self, key):
        del self.objects[key]


def verify_storage_adapter():
    env = {"XOCLIP_R2_ENDPOINT": "https://account.r2.cloudflarestorage.com", "XOCLIP_R2_BUCKET": "fixture",
           "XOCLIP_R2_ACCESS_KEY_ID": "test-key", "XOCLIP_R2_SECRET_ACCESS_KEY": "test-secret"}
    with patch.dict(os.environ, env):
        store = R2Store.from_env()
    key = "workspace/video.mp4"
    url = urlsplit(store.sign_part(key, "multipart", 2, 99, 123))
    query = parse_qs(url.query)
    assert url.path == "/fixture/workspace/video.mp4"
    assert query["uploadId"] == ["multipart"] and query["partNumber"] == ["2"]
    assert query["X-Amz-SignedHeaders"] == ["content-length;host"] and query["X-Amz-Expires"] == ["123"]
    with Stubber(store.client) as stub:
        stub.add_response("complete_multipart_upload", {}, {
            "Bucket": "fixture", "Key": key, "UploadId": "multipart", "IfNoneMatch": "*",
            "MultipartUpload": {"Parts": [{"PartNumber": 1, "ETag": '"part"'}]},
        })
        store.complete(key, "multipart", [{"PartNumber": 1, "ETag": '"part"', "Size": 99}])
        stub.assert_no_pending_responses()
    print("PASS the R2 SDK signs the part and its content length and completes against an unused key")

    with TemporaryDirectory(prefix="xoclip-upload-fixtures-") as directory:
        staged = Path(directory) / "staged.mp4"
        with Stubber(store.client) as stub:
            request = {"Bucket": "fixture", "Key": key, "IfMatch": '"saved"'}
            stub.add_response("get_object", {
                "ContentLength": 4, "Body": StreamingBody(BytesIO(b"data"), 4),
            }, request)
            store.stage(key, '"saved"', 4, staged, lambda: None)
            assert staged.read_bytes() == b"data"
            stub.add_response("get_object", {
                "ContentLength": 5, "Body": StreamingBody(BytesIO(b"other"), 5),
            }, request)
            try:
                store.stage(key, '"saved"', 4, staged, lambda: None)
            except StorageUnavailable:
                assert staged.read_bytes() == b"data"
            else:
                raise AssertionError("an object at a different size was staged")
        store.close()
        print("PASS staging uses the saved ETag and rejects a different byte count")
        visual = Path(directory) / "video.mp4"
        audio = Path(directory) / "audio.mp4"
        ffmpeg = ["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000"]
        subprocess.run([*ffmpeg, "-f", "lavfi", "-i", "color=s=128x72", "-t", "1", "-c:v", "mpeg4",
                        "-c:a", "aac", str(visual)], check=True, timeout=15)
        subprocess.run([*ffmpeg, "-t", "1", "-c:a", "aac", str(audio)], check=True, timeout=15)
        with visual.open("rb") as handle:
            assert has_mp4_header(handle.read(64))
        assert probe_mp4(visual) == 1 and type(probe_mp4(visual)) is int
        assert not probe_mp4(audio) and not has_mp4_header(b"not a video")
    print("PASS FFprobe distinguishes an MP4 video with audio from audio-only content")


def main():
    verify_storage_adapter()
    first, second = uuid4(), uuid4()
    settings = Settings(os.environ["XOCLIP_HOSTED_DATABASE_URL"], "https://auth.example.test", "sb_publishable_test")
    storage = StorageFixture()

    def supabase(request):
        user_id = first if request.headers["authorization"] == "Bearer first" else second
        return httpx.Response(200, json={"id": str(user_id), "role": "authenticated",
                                         "app_metadata": {"providers": ["google"]}})

    with TestClient(create_app(settings, auth_transport=httpx.MockTransport(supabase), upload_store=storage)) as client:
        client.headers["Authorization"] = "Bearer first"
        workspace = client.post("/v1/workspaces/personal").json()["id"]
        prefix = f"/v1/workspaces/{workspace}/uploads"
        assert client.post(prefix, json={"filename": "bigger.mp4", "size": 513 * 1024 * 1024}).status_code == 422
        assert client.post(prefix, json={"filename": "text.txt", "size": 1024}).status_code == 422

        def start(size):
            response = client.post(prefix, json={"filename": "source.mp4", "size": size})
            assert response.status_code == 201, response.text
            document = response.json()
            key = next(reversed(storage.open))
            return f"{prefix}/{document['id']}", key, document

        url, key, session = start(PART + 99)
        assert session["part_size"] == PART
        assert client.post(url + "/parts/1").json()["length"] == PART
        assert client.post(url + "/parts/3").status_code == 422
        storage.open[key]["parts"].append({"PartNumber": 1, "Size": PART, "ETag": '"part-1"'})
        assert client.get(url).json()["uploaded_parts"] == [1]
        assert client.post(url + "/finalize").status_code == 409
        assert client.post(url + "/parts/2").json()["length"] == 99
        storage.open[key]["parts"].append({"PartNumber": 2, "Size": 100, "ETag": '"wrong-size"'})
        assert client.post(url + "/finalize").status_code == 409
        storage.open[key]["parts"][-1] = {"PartNumber": 2, "Size": 99, "ETag": '"part-2"'}
        with ThreadPoolExecutor(max_workers=2) as threads:
            ready, retry = threads.map(lambda _: client.post(url + "/finalize"), range(2))
        assert ready.status_code == 200 and ready.json()["status"] == "ready", ready.text
        assert ready.json()["source_seconds"] == 360
        assert retry.json() == client.post(url + "/finalize").json() == ready.json() and storage.completions == 1
        assert client.post(url + "/parts/2").status_code == 409
        for suffix, call in (("", client.get), ("/parts/1", client.post), ("/finalize", client.post)):
            assert call(url + suffix, headers={"Authorization": "Bearer second"}).status_code == 404
        print("PASS multipart resume, exact part size, idempotent finalize, and workspace isolation")

        recover_url, recover_key, _ = start(99)
        storage.open[recover_key]["parts"] = [{"PartNumber": 1, "Size": 99, "ETag": '"part"'}]
        storage.fail_after_completion = True
        assert client.post(recover_url + "/finalize").status_code == 503
        storage.fail_after_completion = False
        assert client.post(recover_url + "/finalize").json()["status"] == "ready"
        assert storage.completions == 2

        bad_url, bad_key, bad = start(99)
        storage.objects[bad_key] = {"size": 99, "upload_id": str(uuid4()), "etag": '"foreign"', "valid": True}
        assert client.post(bad_url + "/finalize").status_code == 409 and bad_key in storage.objects
        storage.objects[bad_key]["upload_id"] = bad["id"]
        storage.objects[bad_key]["size"] = 100
        assert client.post(bad_url + "/finalize").status_code == 422 and bad_key not in storage.objects

        media_url, media_key, media = start(99)
        storage.objects[media_key] = {"size": 99, "upload_id": media["id"], "etag": '"invalid"', "valid": False}
        assert client.post(media_url + "/finalize").status_code == 422
        assert client.get(media_url).json()["status"] == "rejected" and media_key not in storage.objects
        print("PASS storage recovery, object identity, byte count, and unapproved content")

        stale_url, _, _ = start(99)
        with patch("saas.api.uploads.datetime") as clock:
            clock.now.return_value = datetime.now(timezone.utc) + timedelta(days=2)
            assert client.get(stale_url).json()["status"] == "expired"
            assert client.post(stale_url + "/parts/1").status_code == 410
            assert client.post(stale_url + "/finalize").status_code == 410
        print("PASS expired sessions cannot sign or finalize")


if __name__ == "__main__":
    main()
