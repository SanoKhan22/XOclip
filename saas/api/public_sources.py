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

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, Field

from .public_vod import MetadataLimiter, TwitchGraphQL, VodLookupFailed, VodUnavailable

router = APIRouter(prefix="/v1/public", tags=["Public sources"])

# Full links only, or a bare id. A short twitch.tv/videos/<id> form is what every Twitch share button produces.
_LINK = re.compile(r"^https://(?:www\.)?twitch\.tv/videos/([0-9]{1,24})/?(?:\?[^\s#]*)?(?:#[^\s]*)?$", re.I | re.ASCII)
_ID = re.compile(r"^[0-9]{1,24}$", re.ASCII)

# Twelve lookups a minute per address. Generous for a person pasting links, tight enough that one address cannot spend the
# server's whole Twitch allowance.
LIMITER = MetadataLimiter(capacity=12, per_seconds=60.0)


class VodLink(BaseModel):
    url: str = Field(min_length=1, max_length=500)


class PublicVodCard(BaseModel):
    video_id: str
    title: str
    duration_seconds: int
    broadcaster_login: str
    broadcaster_name: str
    thumbnail_url: str | None = None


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
