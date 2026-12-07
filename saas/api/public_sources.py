"""Public Twitch VOD metadata for visitors who are not signed in.

Roadmap 03a asks for someone to paste a public recording link on Home before they have an account, with Helix unavailable
and no Twitch app credentials. Every other route in this API is workspace-scoped and needs a bearer token, so this one is
deliberately separate and deliberately small: it reads public metadata and does nothing else.

It accepts a Twitch link or a bare numeric id and answers with the same card fields the signed-in preview returns. It never
accepts a media URL, so nothing user-supplied can reach a downloader.
"""

import re
from time import monotonic
from urllib.parse import urlsplit
from uuid import UUID, uuid4

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, Field

from saas.data import uploads as uploads_data
from saas.workers.acquire import MAX_SOURCE_SECONDS

from .creators import authorize
from .dependencies import Database, UserId
from saas.data.sources import SourceKind, identify

from .public_vod import MetadataLimiter, TwitchGraphQL, VodLookupFailed, VodUnavailable
from .source_codes import SourceError, SourceReason, envelope

router = APIRouter(prefix="/v1/public", tags=["Public sources"])

# Full links only, or a bare id. A short twitch.tv/videos/<id> form is what every Twitch share button produces.
_LINK = re.compile(r"^https://(?:www\.)?twitch\.tv/videos/([0-9]{1,24})/?(?:\?[^\s#]*)?(?:#[^\s]*)?$", re.I | re.ASCII)
_ID = re.compile(r"^[0-9]{1,24}$", re.ASCII)

# Twelve lookups a minute per address. Generous for a person pasting links, tight enough that one address cannot spend the
# server's whole Twitch allowance.
LIMITER = MetadataLimiter(capacity=12, per_seconds=60.0)


class VodLink(BaseModel):
    url: str = Field(min_length=1, max_length=500)


class PublicAcquiring(BaseModel):
    """The source a visitor is waiting on, with the same fields the creator route returns."""
    id: UUID
    status: str
    source_ref: str | None = None
    source_seconds: int
    reason: str | None = None


class PublicVodCard(BaseModel):
    video_id: str
    title: str
    duration_seconds: int
    broadcaster_login: str
    broadcaster_name: str
    thumbnail_url: str | None = None
    recorded_at: str | None = None
    # G1.1 asks the preflight to return "language when known" and the bounds a client needs to refuse early.
    # Twitch does not state a language, so this is None there and filled in by providers that do.
    language: str | None = None
    # The import limit, reported so the composer can disable Clip before a person presses it instead of after
    # the request fails with `too_long`.
    max_import_seconds: int = MAX_SOURCE_SECONDS


def _video_id(value: str) -> str:
    text = value.strip()
    if _ID.fullmatch(text):
        return text
    match = _LINK.fullmatch(text)
    if match:
        return match.group(1)
    raise HTTPException(422, "Paste a Twitch recording link, like https://www.twitch.tv/videos/1234567890")


@router.post("/twitch-vod", response_model=PublicVodCard, response_model_exclude_none=True)
def public_twitch_vod(body: VodLink, request: Request, response: Response):
    """Read a public recording's card fields without a session.

    No `Cache-Control: no-store` here: the answer is the same for everyone and depends only on the video id, so a short
    shared cache is correct and spares Twitch the repeat lookups.
    """
    # Identify the caller by address for the limiter only. It is not identity and grants nothing.
    address = request.client.host if request.client else "unknown"
    if not LIMITER.take(address, monotonic()):
        raise HTTPException(429, "Too many links at once. Wait a moment.")
    video_id = _video_id(body.url)
    try:
        vod = TwitchGraphQL().lookup(video_id)
    except VodUnavailable as error:
        # A missing, expired or restricted recording is a normal answer. 404 with the same body shape either way, so the
        # client cannot tell a private recording from one that never existed.
        raise HTTPException(404, str(error)) from None
    except VodLookupFailed:
        raise HTTPException(503, "Twitch could not be reached. Try again shortly, or upload an MP4.") from None
    response.headers["Cache-Control"] = "public, max-age=60"
    return PublicVodCard(**vod.card())


class VodSubmit(BaseModel):
    """A recording to import, plus the window to keep.

    Every field is either a validated value or absent. `video_id` is re-derived from `url` rather than trusted, so a
    caller cannot point the downloader at an arbitrary id the link never named.
    """
    url: str = Field(min_length=1, max_length=500)
    title: str = Field(default="Twitch recording", max_length=300)
    duration_seconds: int = Field(gt=0)
    start_seconds: int | None = Field(default=None, ge=0)
    end_seconds: int | None = Field(default=None, gt=0)


@router.post("/twitch-vod/jobs", response_model=PublicAcquiring, status_code=202)
def submit_public_twitch_vod(body: VodSubmit, request: Request, response: Response,
                             workspace_id: UUID, user_id: UserId, conn: Database):
    """Import a public Twitch recording without registering its channel as a creator.

    The creator-scoped route needs an OAuth-connected channel so it can record live streams on that channel's behalf.
    Importing a pasted recording needs none of that: the link names the video, and the workspace is the caller's own.
    Requiring a creator here meant a person could not clip a public VOD at all unless they had already added its
    channel, which is why Home had no working Twitch intake.

    Admission is otherwise unchanged: the same `upload_sessions` row, the same worker, the same `POST /jobs` once it
    is `ready`. Only the "is this channel registered" gate is gone (Goals.md G1.3, D7).
    """
    authorize(conn, workspace_id, user_id, response)
    address = request.client.host if request.client else "unknown"
    if not LIMITER.take(address, monotonic()):
        raise HTTPException(429, "Too many links at once. Wait a moment.")
    # One recognised recording, whichever service it came from. `identify` rebuilds the fetch URL from the
    # reference, so the downloader never receives a URL the browser supplied (G1.3).
    source = identify(body.url)
    if source is None:
        raise HTTPException(422, "Paste a link to a Twitch recording, a YouTube video or a public Drive file.")
    video_id = source.ref if source.kind is not SourceKind.twitch_vod else _video_id(body.url)
    seconds = body.duration_seconds
    start, end = body.start_seconds, body.end_seconds
    if (start is None) != (end is None):
        raise HTTPException(422, "Choose both a start and an end time, or neither.")
    if start is not None and end is not None:
        if not 0 <= start < end <= seconds:
            raise HTTPException(422, "Choose an end time after the start and within the recording.")
        seconds = end - start
    if seconds > MAX_SOURCE_SECONDS:
        raise HTTPException(422, "This recording is too long to import.")

    existing = uploads_data.acquiring_active_for(
        conn, workspace_id, video_id, source.kind.value, start, end)
    if existing is not None:
        return _public_view(existing)

    source_id = uuid4()
    row = uploads_data.create_acquiring(
        conn, source_id, workspace_id, user_id, body.title, video_id, seconds,
        start_seconds=start, end_seconds=end, recording_seconds=body.duration_seconds,
        source_kind=source.kind.value)
    dispatch = getattr(request.app.state, "acquire_dispatch", None)
    if dispatch is not None:
        dispatch(str(source_id))
    return _public_view(row)


def _public_view(row):
    return {"id": row["id"], "status": row["status"], "source_ref": row["source_ref"],
            "source_seconds": row["source_seconds"], "reason": row.get("acquisition_reason")}


@router.get("/twitch-vod/status", response_model=PublicAcquiring | None)
def public_twitch_vod_status(response: Response, workspace_id: UUID, video_id: str,
                             user_id: UserId, conn: Database, kind: str = "twitch_vod"):
    """Whether a pasted recording has finished downloading.

    Mirrors the creator route's status so the Home bar can follow an import without knowing about creators. A
    recording this workspace has not imported answers `null` rather than 404: "nothing started yet" is the normal
    answer while someone is still typing, not an error.
    """
    authorize(conn, workspace_id, user_id, response)
    reference = video_id.strip()
    # The reference shape differs per provider: Twitch is numeric, YouTube is 11 characters, Drive is a long id.
    # Validating it as Twitch would refuse every Drive import with a message about the wrong service.
    if kind not in {k.value for k in SourceKind}:
        raise HTTPException(422, "That is not a supported source kind.")
    if kind == SourceKind.twitch_vod.value and not _ID.fullmatch(reference):
        raise HTTPException(422, "That is not a Twitch video id.")
    row = uploads_data.acquiring_active_for(conn, workspace_id, reference, kind)
    if row is None:
        latest = conn.execute(
            """SELECT * FROM xoclip.upload_sessions
               WHERE workspace_id = %s AND source_kind = %s AND source_ref = %s
               ORDER BY created_at DESC LIMIT 1""", (workspace_id, kind, reference)).fetchone()
        return _public_view(latest) if latest is not None else None
    return _public_view(row)


@router.post("/source", response_model=PublicVodCard, response_model_exclude_none=True)
def public_source(body: VodLink, request: Request, response: Response):
    """Read any supported public recording's card fields without a session.

    One route for every provider, so the intake bar asks once and gets the same shape back whichever service the
    link names. Twitch is answered from its GraphQL lookup; Drive from the MP4 header, which is a 256 KiB range
    request rather than the whole file. YouTube is answered when its extractor cooperates, and refused with a
    typed reason when it does not - the bot check is a real answer, not an error to retry forever.
    """
    address = request.client.host if request.client else "unknown"
    if not LIMITER.take(address, monotonic()):
        raise HTTPException(429, "Too many links at once. Wait a moment.")
    source = identify(body.url)
    if source is None:
        raise HTTPException(422, "Paste a link to a Twitch recording, a YouTube video or a public Drive file.")
    response.headers["Cache-Control"] = "public, max-age=60"

    if source.kind is SourceKind.twitch_vod:
        return public_twitch_vod(body, request, Response())

    if source.kind is SourceKind.google_drive:
        from saas.workers.drive_source import head_duration

        try:
            seconds = head_duration(source.ref)
        except Exception:  # noqa: BLE001 - an unreadable header is a normal answer, not a server fault
            seconds = None
        if not seconds:
            raise SourceError(SourceReason.provider_unavailable,
                              "That Drive file could not be read. Check it is shared with anyone who has the link.")
        return PublicVodCard(video_id=source.ref, title="Drive video", duration_seconds=int(round(seconds)),
                             broadcaster_login="drive", broadcaster_name="Google Drive")

    from saas.workers.youtube_source import metadata

    try:
        info = metadata(source.ref)
    except ImportError:
        raise SourceError(SourceReason.provider_unavailable,
                          "This server cannot read YouTube links right now. Paste a Drive link or upload the file.") from None
    except Exception as error:  # noqa: BLE001 - the extractor's refusal is the answer
        if "not a bot" in str(error):
            raise SourceError(SourceReason.provider_unavailable,
                              "YouTube asked this server to confirm it is not a bot. Paste a Drive link, "
                              "a Twitch recording, or upload the file.") from None
        raise SourceError(SourceReason.not_found, "That YouTube video could not be read.") from None
    if info["is_live"]:
        raise SourceError(SourceReason.not_found, "That link is a live stream. Paste a recording instead.")
    if not info["duration_seconds"]:
        raise SourceError(SourceReason.no_duration, "That YouTube video has no readable length.")
    return PublicVodCard(video_id=info["video_id"], title=info["title"],
                         duration_seconds=info["duration_seconds"],
                         broadcaster_login=info["uploader"] or "youtube",
                         broadcaster_name=info["uploader"] or "YouTube",
                         thumbnail_url=info["thumbnail_url"])
