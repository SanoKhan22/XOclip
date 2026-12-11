"""R2 multipart operations for the hosted upload service."""

import logging
import os
from contextlib import closing
from hashlib import file_digest
from urllib.parse import urlsplit

import boto3
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError

from .media import ProbeUnavailable, has_mp4_header, probe_media, probe_mp4

log = logging.getLogger(__name__)


class StorageUnavailable(Exception):
    """An object storage or media inspection operation should be retried."""


class R2Store:
    def __init__(self, client, bucket):
        self.client = client
        self.bucket = bucket

    @classmethod
    def from_env(cls):
        names = ("XOCLIP_R2_ENDPOINT", "XOCLIP_R2_BUCKET", "XOCLIP_R2_ACCESS_KEY_ID", "XOCLIP_R2_SECRET_ACCESS_KEY")
        endpoint, bucket, access_key, secret_key = (os.environ.get(name) for name in names)
        if not all((endpoint, bucket, access_key, secret_key)):
            if any((endpoint, bucket, access_key, secret_key)):
                log.warning("R2 uploads disabled because configuration is incomplete")
            return None
        url = urlsplit(endpoint)
        if (url.scheme != "https" or not (url.hostname or "").endswith(".r2.cloudflarestorage.com")
                or url.username is not None or url.port is not None or url.path not in ("", "/")
                or url.query or url.fragment):
            raise ValueError("XOCLIP_R2_ENDPOINT must be the HTTPS origin of the R2 account.")
        client = boto3.client(
            "s3", endpoint_url=endpoint, region_name="auto",
            aws_access_key_id=access_key, aws_secret_access_key=secret_key,
            config=Config(signature_version="s3v4", connect_timeout=3, read_timeout=8,
                          retries={"total_max_attempts": 2}, s3={"addressing_style": "path"},
                          request_checksum_calculation="when_required", response_checksum_validation="when_required"),
        )
        return cls(client, bucket)

    def close(self):
        self.client.close()

    def _call(self, operation, key, *, missing=(), **kwargs):
        try:
            return getattr(self.client, operation)(Bucket=self.bucket, Key=key, **kwargs)
        except ClientError as exc:
            code = exc.response.get("Error", {}).get("Code")
            if code in missing:
                return None
            log.warning("R2 %s returned HTTP %s", operation, exc.response.get("ResponseMetadata", {}).get("HTTPStatusCode"))
        except BotoCoreError as exc:
            log.warning("R2 %s failed (%s)", operation, type(exc).__name__)
        raise StorageUnavailable

    def begin(self, key, upload_id):
        return self._call("create_multipart_upload", key, ContentType="video/mp4",
                          Metadata={"upload-id": str(upload_id)})["UploadId"]

    def _sign(self, operation, key, expires, **params):
        try:
            return self.client.generate_presigned_url(
                operation, Params={"Bucket": self.bucket, "Key": key, **params}, ExpiresIn=expires,
            )
        except BotoCoreError as exc:
            log.warning("R2 signing failed (%s)", type(exc).__name__)
            raise StorageUnavailable from None

    def sign_part(self, key, multipart_id, number, length, expires):
        return self._sign("upload_part", key, expires, UploadId=multipart_id, PartNumber=number, ContentLength=length)

    def parts(self, key, multipart_id):
        response = self._call("list_parts", key, UploadId=multipart_id, missing=("NoSuchUpload",))
        if response is None:
            return []
        if response.get("IsTruncated"):
            # Sessions allow at most 32 parts, far below the list limit.
            raise StorageUnavailable
        return response.get("Parts", [])

    def head(self, key):
        data = self._call("head_object", key, missing=("404", "NotFound", "NoSuchKey"))
        if data is None:
            return None
        return {"size": data["ContentLength"], "upload_id": data.get("Metadata", {}).get("upload-id"),
                "etag": data["ETag"]}

    def abort_multipart(self, key, multipart_id):
        """Abandon a multipart upload, releasing any parts already sent.

        Without this an abandoned upload keeps every sent part billed as storage, and it is invisible in the
        dashboard, so it is a quiet cost rather than a visible bug.
        """
        # Through `_call` like every other operation: this used `self._client`/`self._bucket`, which do not
        # exist (the store keeps `self.client`/`self.bucket`), so every abandonment raised AttributeError and
        # no part was ever released. Caught by sweeping real abandoned uploads in production.
        self._call("abort_multipart_upload", key, UploadId=multipart_id)

    def complete(self, key, multipart_id, parts):
        completed = [{"PartNumber": part["PartNumber"], "ETag": part["ETag"]} for part in parts]
        self._call("complete_multipart_upload", key, UploadId=multipart_id, IfNoneMatch="*",
                   MultipartUpload={"Parts": completed})

    def video_seconds(self, key, etag):
        result = self._call("get_object", key, Range="bytes=0-63", IfMatch=etag)
        try:
            with closing(result["Body"]) as body:
                header = body.read()
            if not has_mp4_header(header):
                return None
            return probe_mp4(self._sign("get_object", key, 60, IfMatch=etag), etag=etag)
        except (BotoCoreError, ProbeUnavailable):
            raise StorageUnavailable from None

    def media_facts(self, key, etag):
        """Rotation, frame rate and VFR alongside the duration (Goals.md G3.1.1).

        `video_seconds` answers one question - how long is this - because that is all the admission gate needs. A rotated
        or variable-frame-rate source needs three more, and they can only be read at ingest: by the time a render starts,
        the damage is a crop from the wrong axis or captions drifting near the end of the clip.
        """
        result = self._call("get_object", key, Range="bytes=0-63", IfMatch=etag)
        try:
            with closing(result["Body"]) as body:
                header = body.read()
            if not has_mp4_header(header):
                return None
            return probe_media(self._sign("get_object", key, 60, IfMatch=etag), etag=etag)
        except (BotoCoreError, ProbeUnavailable):
            raise StorageUnavailable from None

    def delete(self, key):
        self._call("delete_object", key)

    def put_artifact(self, key, path):
        size = path.stat().st_size
        if size <= 0:
            raise StorageUnavailable
        content_type = {".jpg": "image/jpeg", ".json": "application/json"}.get(path.suffix, "video/mp4")
        with path.open("rb") as body:
            digest = file_digest(body, "sha256").hexdigest()
            body.seek(0)
            self._call("put_object", key, missing=("PreconditionFailed", "412"), Body=body,
                       ContentLength=size, ContentType=content_type, CacheControl="private, no-store",
                       IfNoneMatch="*", Metadata={"sha256": digest})
        saved = self._call("head_object", key, missing=("404", "NotFound", "NoSuchKey"))
        if not saved or saved["ContentLength"] != size or saved.get("Metadata", {}).get("sha256") != digest:
            raise StorageUnavailable
        return saved["ETag"], size

    def sign_thumbnail(self, key, expires):
        return self._sign("get_object", key, expires, ResponseContentType="image/jpeg",
                          ResponseCacheControl="private, no-store")

    def sign_artifact(self, key, clip_id, *, download, expires):
        disposition = "attachment" if download else "inline"
        return self._sign("get_object", key, expires, ResponseContentType="video/mp4",
                          ResponseContentDisposition=f'{disposition}; filename="xoclip-{clip_id}.mp4"',
                          ResponseCacheControl="private, no-store")

    def sign_proxy(self, key, expires):
        # A proxy is fetched by a <video> element, so it must be an inline GET with ranges allowed. `no-store` keeps it out
        # of shared caches: this is one creator's footage behind a short-lived signature.
        return self._sign("get_object", key, expires, ResponseContentType="video/mp4",
                          ResponseContentDisposition="inline", ResponseCacheControl="private, no-store")

    def head_object_size(self, key):
        """Size in bytes, or None when the object is absent. Used to decide whether a proxy has been built yet."""
        try:
            head = self._call("head_object", key, missing=("404", "NotFound", "NoSuchKey"))
        except StorageUnavailable:
            return None
        return int(head["ContentLength"]) if head else None

    def sign_source_preview(self, key, expires):
        return self._sign("get_object", key, expires, ResponseContentType="video/mp4",
                          ResponseContentDisposition="inline", ResponseCacheControl="private, no-store")

    def stage(self, key, etag, size, path, check_active):
        response = self._call("get_object", key, IfMatch=etag)
        try:
            with closing(response["Body"]) as body:
                if response["ContentLength"] != size:
                    raise StorageUnavailable
                written = 0
                with path.open("wb") as target:
                    for chunk in body.iter_chunks(chunk_size=1024 * 1024):
                        check_active()
                        written += len(chunk)
                        if written > size:
                            raise StorageUnavailable
                        target.write(chunk)
                if written != size:
                    raise StorageUnavailable
        except BotoCoreError:
            raise StorageUnavailable from None
