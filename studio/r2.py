"""Putting a clip in Cloudflare R2, so Instagram can fetch it from a signed https link.

Instagram takes a video by address, not as an upload. Normally XOclip hands it a link to its own site (see
accounts.clip_link); with an R2 bucket configured the clip is uploaded there first, Instagram is given a signed
link that expires in an hour, and the file is deleted once Instagram has it. Nothing here is needed for a site
that serves its own clips over https.

The settings are XOCLIP_R2_ACCOUNT_ID, XOCLIP_R2_BUCKET, XOCLIP_R2_KEY_ID and XOCLIP_R2_SECRET (or
XOCLIP_R2_SECRET_FILE). Requests are signed with AWS signature version 4, the scheme R2's S3 API uses."""
import hashlib
import hmac
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote

import httpx

from . import config

ALGORITHM = "AWS4-HMAC-SHA256"
REGION = "auto"
SERVICE = "s3"
UNSIGNED = "UNSIGNED-PAYLOAD"      # the file is sent as it is; R2 accepts this for signed uploads


def configured() -> bool:
    return all((config.R2_ACCOUNT_ID, config.R2_BUCKET, config.R2_KEY_ID, config.r2_secret()))


def _host() -> str:
    return f"{config.R2_ACCOUNT_ID}.r2.cloudflarestorage.com"


def _path(key: str) -> str:
    return "/" + quote(f"{config.R2_BUCKET}/{key}", safe="/~")


def _stamp() -> tuple:
    when = datetime.now(timezone.utc)
    return when.strftime("%Y%m%dT%H%M%SZ"), when.strftime("%Y%m%d")


def _sign(key: bytes, message: str) -> bytes:
    return hmac.new(key, message.encode(), hashlib.sha256).digest()


def _signing_key(date: str, region: str = REGION, service: str = SERVICE) -> bytes:
    k = _sign(("AWS4" + config.r2_secret()).encode(), date)
    for part in (region, service, "aws4_request"):
        k = _sign(k, part)
    return k


def _scope(date: str) -> str:
    return f"{date}/{REGION}/{SERVICE}/aws4_request"


def _signature(canonical: str, stamp: str, date: str) -> str:
    to_sign = "\n".join((ALGORITHM, stamp, _scope(date), hashlib.sha256(canonical.encode()).hexdigest()))
    return hmac.new(_signing_key(date), to_sign.encode(), hashlib.sha256).hexdigest()


def _send(method: str, key: str, body: bytes = b"", content_type: str = "") -> httpx.Response:
    """One signed request to the bucket. The host is signed but left to httpx to send, so both always agree."""
    stamp, date = _stamp()
    host, path = _host(), _path(key)
    headers = {"x-amz-content-sha256": UNSIGNED, "x-amz-date": stamp}
    if content_type:
        headers["content-type"] = content_type
    named = sorted(("host", *headers))
    canonical_headers = "".join(f"{name}:{(host if name == 'host' else headers[name]).strip()}\n" for name in named)
    canonical = "\n".join((method, path, "", canonical_headers, ";".join(named), UNSIGNED))
    headers["authorization"] = (f"{ALGORITHM} Credential={config.R2_KEY_ID}/{_scope(date)}, "
                                f"SignedHeaders={';'.join(named)}, Signature={_signature(canonical, stamp, date)}")
    return httpx.request(method, f"https://{host}{path}", content=body or None, headers=headers, timeout=900)


def put_file(path: Path, key: str, content_type: str = "video/mp4") -> None:
    """Send one clip to the bucket under `key`."""
    r = _send("PUT", key, path.read_bytes(), content_type)
    if r.status_code >= 400:
        raise RuntimeError(f"Uploading the clip to Cloudflare R2 failed ({r.status_code}): {r.text[:200]}")


def get_link(key: str, seconds: int = 3600) -> str:
    """A link anyone can fetch the clip from, until it expires: the bucket itself stays private."""
    stamp, date = _stamp()
    host, path = _host(), _path(key)
    query = {"X-Amz-Algorithm": ALGORITHM, "X-Amz-Credential": f"{config.R2_KEY_ID}/{_scope(date)}",
             "X-Amz-Date": stamp, "X-Amz-Expires": str(int(seconds)), "X-Amz-SignedHeaders": "host"}
    canonical_query = "&".join(f"{quote(k, safe='')}={quote(v, safe='')}" for k, v in sorted(query.items()))
    canonical = "\n".join(("GET", path, canonical_query, f"host:{host}\n", "host", UNSIGNED))
    signature = _signature(canonical, stamp, date)
    return f"https://{host}{path}?{canonical_query}&X-Amz-Signature={signature}"


def remove(key: str) -> None:
    """Delete a clip once the platform has it. Nothing is checked: a leftover file is not worth failing a post."""
    r = _send("DELETE", key)
    if r.status_code >= 400 and r.status_code != 404:
        raise RuntimeError(f"Removing the clip from Cloudflare R2 failed ({r.status_code})")
