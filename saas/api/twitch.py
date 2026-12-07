"""Public Twitch metadata for workspace-owned creator profiles."""

from datetime import datetime
from threading import Lock
from time import monotonic
from urllib.parse import urlsplit
import re
from uuid import UUID, uuid4

import httpx
from .source_codes import SourceError, SourceReason
from fastapi import APIRouter, HTTPException, Query, Request, Response
from pydantic import BaseModel, Field, ValidationError
from typing import Literal

from saas.data import creators, jobs
from saas.data import uploads as uploads_data
from saas.workers.acquire import MAX_SOURCE_SECONDS
from .auth import has_job_quota_exemption
from .creators import Creator, authorize, find
from .dependencies import Database, UserId

router = APIRouter(prefix="/v1/workspaces/{workspace_id}/creators/{creator_id}", tags=["Creator sources"])
LOGIN = re.compile(r"(?:https://(?:www\.)?twitch\.tv/)?([a-z0-9_]{1,25})/?", re.I | re.ASCII)
VOD = re.compile(r"https://(?:www\.)?twitch\.tv/videos/([0-9]{1,24})/?(?:\?[^\s#]*)?(?:#[^\s]*)?", re.I | re.ASCII)
DURATION = re.compile(r"(?:(\d{1,5})h)?(?:(\d{1,2})m)?(?:(\d{1,2})s)?", re.ASCII)


class ChannelInput(BaseModel):
    channel: str = Field(max_length=200)


class SourceRange(BaseModel):
    start_seconds: int = Field(strict=True, ge=0)
    end_seconds: int = Field(strict=True, gt=0)


class CheckedRange(SourceRange):
    source_seconds: int


class AcquiringSource(BaseModel):
    """A source being fetched from Twitch.

    Deliberately not `UploadSession`: there are no parts to receive and no upload expiry, and reusing that model
    would make a client render an upload progress bar for something it never sends.
    """

    id: UUID
    status: Literal["pending", "ready", "rejected", "expired"]
    source_kind: str
    source_ref: str | None = None
    source_seconds: int | None = None
    # Present only when the acquisition refused, so the dashboard can say why instead of showing a spinner.
    reason: str | None = None


class AcquisitionStatus(BaseModel):
    """What the dashboard needs to render the source card honestly.

    `empty` is a real state, not an error: nobody has started this recording, which is when the confirm button
    should submit. `retryable` exists so a client does not have to infer it from `state` and get the inference
    wrong -- retrying while a download runs would start a second one.
    """

    state: Literal["empty", "pending", "ready", "failed"]
    source_id: UUID | None = None
    source_seconds: int | None = None
    reason: str | None = None
    retryable: bool = False


class VodJobInput(BaseModel):
    """What the dashboard already knows from the preview, resent so admission needs no second lookup."""

    url: str = Field(max_length=500)
    video_id: str = Field(max_length=24)
    duration_seconds: int = Field(strict=True, ge=0)
    title: str = Field(default="Twitch recording", max_length=200)
    source_range: SourceRange | None = None


class LinkInput(BaseModel):
    url: str = Field(max_length=500)
    source_range: SourceRange | None = None


class VODPreview(BaseModel):
    video_id: str
    title: str
    broadcaster_login: str
    duration_seconds: int
    thumbnail_url: str | None = None


class LinkPreview(VODPreview):
    source_range: CheckedRange | None = None


class Recording(VODPreview):
    created_at: datetime


class RecordingsPage(BaseModel):
    items: list[Recording]
    next_cursor: str | None


class TwitchMetadata:
    def __init__(self, client, client_id, secret):
        self.client = client
        self.client_id = client_id
        self.secret = secret
        self.lock = Lock()
        self.token = ""
        self.refresh_at = 0.0

    def _token(self, rejected=None):
        with self.lock:
            if monotonic() >= self.refresh_at or self.token == rejected:
                response = self.client.post("https://id.twitch.tv/oauth2/token", data={
                    "client_id": self.client_id, "client_secret": self.secret, "grant_type": "client_credentials",
                })
                response.raise_for_status()
                payload = response.json()
                self.token = payload["access_token"]
                self.refresh_at = monotonic() + max(0, int(payload["expires_in"]) - 60)
            return self.token

    def page(self, resource, params):
        def read(token):
            return self.client.get(f"https://api.twitch.tv/helix/{resource}", params=params,
                                   headers={"Client-Id": self.client_id, "Authorization": f"Bearer {token}"})

        try:
            token = self._token()
            response = read(token)
            if response.status_code == 401:
                response = read(self._token(rejected=token))
            response.raise_for_status()
            payload = response.json()
            rows = payload["data"]
            cursor = payload.get("pagination", {}).get("cursor")
            if cursor is not None and (not isinstance(cursor, str) or not 1 <= len(cursor) <= 512):
                raise ValueError("Malformed provider cursor")
            if not isinstance(rows, list) or any(not isinstance(row, dict) for row in rows):
                raise ValueError("Malformed provider response")
        except (httpx.HTTPError, AttributeError, KeyError, TypeError, ValueError):
            raise HTTPException(503, "Twitch metadata is temporarily unavailable.") from None
        return rows, cursor

    def lookup(self, resource, parameter, value):
        rows, _ = self.page(resource, {parameter: value})
        return rows[0] if rows else None


def metadata(request):
    client = request.app.state.twitch_metadata
    if client is None:
        raise HTTPException(503, "Twitch preview is not configured for this deployment.")
    return client


@router.post("/twitch-vod/jobs", response_model=AcquiringSource, status_code=202)
def submit_vod(workspace_id: UUID, creator_id: UUID, body: VodJobInput, request: Request, response: Response,
               user_id: UserId, conn: Database):
    """Prepare a Twitch recording as a source without creating a job.

    The contract stays single on purpose (Goals.md G1.3, D7): this creates the same `pending` source row an
    upload creates and starts the acquisition. Once the worker marks it `ready`, the ordinary `POST /jobs`
    admits it -- one admission path, one idempotency rule, one allowance check.
    """
    authorize(conn, workspace_id, user_id, response)
    channel = find(conn, workspace_id, creator_id)["twitch_channel"]
    if channel is None:
        raise SourceError(SourceReason.channel_not_connected, "Connect a Twitch channel in Creator Setup first.")
    url = VOD.fullmatch(body.url.strip())
    if not url:
        raise SourceError(SourceReason.malformed_url, "Paste a Twitch recorded video URL.")
    if body.duration_seconds < 1:
        raise SourceError(SourceReason.no_duration, "This video does not have a recorded duration yet.")
    seconds = body.duration_seconds
    if body.source_range is not None:
        if not body.source_range.start_seconds < body.source_range.end_seconds <= seconds:
            raise SourceError(SourceReason.invalid_range,
                              "Choose an end time after the start and within the recording.")
        seconds = body.source_range.end_seconds - body.source_range.start_seconds
    if seconds > MAX_SOURCE_SECONDS:
        # Rejected rather than clamped: a clamp would deliver a partial recording nobody asked for.
        raise SourceError(SourceReason.too_long, "This recording is too long to import.")

    existing = uploads_data.acquiring_active_for(conn, workspace_id, body.video_id)
    if existing is not None:
        return _acquiring_view(existing)

    source_id = uuid4()
    # The offsets are stored, not just used to compute `seconds`: acquisition has to download the same window the
    # creator chose. Keeping only the length made every ranged import fail the duration check, because the worker
    # downloaded from 0:00 and compared that against a shorter expectation.
    row = uploads_data.create_acquiring(
        conn, source_id, workspace_id, user_id, body.title, body.video_id, seconds,
        start_seconds=body.source_range.start_seconds if body.source_range else None,
        end_seconds=body.source_range.end_seconds if body.source_range else None,
        recording_seconds=body.duration_seconds)
    dispatch = getattr(request.app.state, "acquire_dispatch", None)
    if dispatch is not None:
        dispatch(str(source_id))
    return _acquiring_view(row)


def _acquiring_view(row):
    """The dashboard needs the source id to follow acquisition, and whether it is still being fetched."""
    return {"id": row["id"], "status": row["status"], "source_kind": row["source_kind"],
            "source_ref": row["source_ref"], "source_seconds": row["source_seconds"],
            "reason": row.get("acquisition_reason")}


@router.put("/twitch-channel", response_model=Creator)
def connect_channel(workspace_id: UUID, creator_id: UUID, body: ChannelInput, request: Request,
                    response: Response, user_id: UserId, conn: Database):
    authorize(conn, workspace_id, user_id, response, write=True)
    find(conn, workspace_id, creator_id)
    login = LOGIN.fullmatch(body.channel.strip())
    if not login:
        raise HTTPException(422, "Enter a Twitch channel name or channel URL.")
    canonical = login[1].lower()
    row = metadata(request).lookup("users", "login", canonical)
    if row is None:
        raise HTTPException(404, "Twitch channel not found.")
    broadcaster = row.get("id")
    if row.get("login") != canonical or not isinstance(broadcaster, str) or not re.fullmatch(r"[0-9]{1,24}", broadcaster):
        raise HTTPException(503, "Twitch returned an invalid channel.")
    return creators.set_twitch_channel(conn, workspace_id, creator_id, {"id": broadcaster, "login": canonical})


@router.delete("/twitch-channel", response_model=Creator)
def disconnect_channel(workspace_id: UUID, creator_id: UUID, response: Response, user_id: UserId, conn: Database):
    authorize(conn, workspace_id, user_id, response, write=True)
    find(conn, workspace_id, creator_id)
    return creators.set_twitch_channel(conn, workspace_id, creator_id, None)


def duration_seconds(value):
    duration = DURATION.fullmatch(str(value))
    if duration is None:
        raise HTTPException(503, "Twitch returned invalid video metadata.")
    hours, minutes, seconds = (int(part or 0) for part in duration.groups())
    return hours * 3600 + minutes * 60 + seconds


def video_thumbnail(value):
    if not isinstance(value, str) or not value or any(char.isspace() for char in value):
        return None
    cover = value.replace("%{width}", "320").replace("%{height}", "180")
    try:
        parts = urlsplit(cover)
    except ValueError:
        return None
    if parts.scheme != "https" or parts.netloc != "static-cdn.jtvnw.net" or not parts.path:
        return None
    return cover


@router.get("/twitch-vod/status", response_model=AcquisitionStatus)
def acquisition_status(workspace_id: UUID, creator_id: UUID, response: Response, user_id: UserId, conn: Database,
                       video_id: str = Query(min_length=1, max_length=24)):
    """Whether a recording has been fetched, is being fetched, or was never started."""
    authorize(conn, workspace_id, user_id, response)
    row = uploads_data.acquiring_for(conn, workspace_id, video_id)
    if row is None:
        # Nothing started. A 200 with `empty` rather than a 404, because this is a normal state a client asks
        # about on every paste rather than an error.
        return AcquisitionStatus(state="empty")
    if row["status"] == "ready":
        return AcquisitionStatus(state="ready", source_id=row["id"], source_seconds=row["source_seconds"])
    if row["status"] == "pending":
        return AcquisitionStatus(state="pending", source_id=row["id"])
    return AcquisitionStatus(state="failed", source_id=row["id"], reason=row["acquisition_reason"],
                             retryable=True)


@router.get("/twitch-vods", response_model=RecordingsPage)
def list_recordings(workspace_id: UUID, creator_id: UUID, request: Request,
                    response: Response, user_id: UserId, conn: Database,
                    cursor: str | None = Query(default=None, min_length=1, max_length=512)):
    authorize(conn, workspace_id, user_id, response)
    channel = find(conn, workspace_id, creator_id)["twitch_channel"]
    if channel is None:
        raise SourceError(SourceReason.channel_not_connected, "Connect a Twitch channel in Creator Setup first.")
    params = {"user_id": channel["id"], "type": "archive", "sort": "time", "first": "10"}
    if cursor:
        params["after"] = cursor
    rows, next_cursor = metadata(request).page("videos", params)
    items = []
    try:
        for row in rows:
            video_id = row.get("id")
            if (row.get("user_id") != channel["id"] or row.get("type") != "archive"
                    or not isinstance(video_id, str) or not re.fullmatch(r"[0-9]{1,24}", video_id)):
                raise HTTPException(503, "Twitch returned invalid video metadata.")
            total = duration_seconds(row.get("duration"))
            if total > 0:
                items.append(Recording(video_id=video_id, title=row.get("title"),
                                       broadcaster_login=channel["login"], duration_seconds=total,
                                       created_at=row.get("created_at"),
                                       thumbnail_url=video_thumbnail(row.get("thumbnail_url"))))
    except ValidationError:
        raise SourceError(SourceReason.provider_unavailable, "Twitch returned invalid video metadata.") from None
    return RecordingsPage(items=items, next_cursor=next_cursor)


@router.post("/twitch-vod/preview", response_model=LinkPreview, response_model_exclude_unset=True)
def preview(workspace_id: UUID, creator_id: UUID, body: LinkInput, request: Request,
            response: Response, user_id: UserId, conn: Database):
    authorize(conn, workspace_id, user_id, response)
    channel = find(conn, workspace_id, creator_id)["twitch_channel"]
    if channel is None:
        raise HTTPException(409, "Connect a Twitch channel in Creator Setup first.")
    url = VOD.fullmatch(body.url.strip())
    if not url:
        raise SourceError(SourceReason.malformed_url, "Paste a Twitch recorded video URL.")
    row = metadata(request).lookup("videos", "id", url[1])
    if row is None:
        raise SourceError(SourceReason.not_found, "Twitch video not found.")
    if row.get("user_id") != channel["id"]:
        raise SourceError(SourceReason.wrong_channel, "This video belongs to a different Twitch channel.")
    if row.get("id") != url[1]:
        raise SourceError(SourceReason.provider_unavailable, "Twitch returned invalid video metadata.")
    total = duration_seconds(row.get("duration"))
    if total < 1:
        raise SourceError(SourceReason.no_duration, "This video does not have a recorded duration yet.")
    fields = {}
    if selected := body.source_range:
        if not selected.start_seconds < selected.end_seconds <= total:
            raise SourceError(SourceReason.invalid_range, "Choose an end time after the start and within the recording.")
        source_seconds = selected.end_seconds - selected.start_seconds
        limit = request.app.state.settings.max_daily_source_seconds
        if limit is not None and not has_job_quota_exemption(request):
            used = jobs.processing_usage(conn, user_id)["used_seconds"]
            if source_seconds > max(0, limit - used):
                raise SourceError(SourceReason.range_exceeds_allowance, "This range exceeds your remaining recorded processing time. Choose a shorter section.")
        fields["source_range"] = CheckedRange(**selected.model_dump(), source_seconds=source_seconds)
    try:
        return LinkPreview(video_id=url[1], title=row.get("title"),
                          broadcaster_login=channel["login"], duration_seconds=total,
                          thumbnail_url=video_thumbnail(row.get("thumbnail_url")), **fields)
    except ValidationError:
        raise HTTPException(503, "Twitch returned invalid video metadata.") from None
