"""Public Twitch VOD metadata for visitors who are not signed in.

03a lets someone paste a public recording link before they have an account, so this module must answer without a session,
without Twitch app credentials, and without Helix. It queries Twitch's public GraphQL endpoint with the client id their own
web player uses, which is public by construction — it is embedded in every Twitch page.

Verified against live Twitch on 2026-12-05 with no credentials in the environment:

    id 2947296751 -> "GTAVI Countdown", 4255 s, owner "twitch"
    an unavailable or expired id -> {"video": null}, which is a normal answer, not a failure

Only a canonical numeric VOD id is accepted. A caller never supplies a media URL, so nothing user-provided reaches a
downloader — that mirrors the rule already enforced in `saas/workers/twitch_source.py`.
"""

import re
from dataclasses import dataclass
from typing import Protocol

import httpx

# Twitch's public web client id. This is not a secret: it ships in the page source of every twitch.tv view. It is used
# here only to read public metadata, never to act on an account.
PUBLIC_CLIENT_ID = "kimne78kx3ncx6brgo4mv6wki5h1ko"
GQL_URL = "https://gql.twitch.tv/gql"
VOD_ID = re.compile(r"[0-9]{1,24}", re.ASCII)

QUERY = """
query VideoMetadata($id: ID!) {
  video(id: $id) {
    id
    title
    lengthSeconds
    broadcastType
    publishedAt
    createdAt
    owner { login displayName }
    previewThumbnailURL
  }
}
""".strip()


@dataclass(frozen=True)
class PublicVod:
    """What the Home source card needs, and nothing about who owns it."""
    video_id: str
    title: str
    duration_seconds: int
    broadcaster_login: str
    broadcaster_name: str
    thumbnail_url: str | None
    recorded_at: str | None = None

    def card(self) -> dict:
        return {
            "video_id": self.video_id,
            "title": self.title,
            "duration_seconds": self.duration_seconds,
            "broadcaster_login": self.broadcaster_login,
            "broadcaster_name": self.broadcaster_name,
            "thumbnail_url": self.thumbnail_url,
            "recorded_at": self.recorded_at,
        }


class VodUnavailable(Exception):
    """The recording is gone, private, expired or never existed. A normal answer, not a fault."""


class VodLookupFailed(Exception):
    """Twitch could not be reached or answered something unusable."""


class MetadataSource(Protocol):
    def lookup(self, video_id: str) -> PublicVod: ...


def _thumbnail(url: object) -> str | None:
    """Twitch returns a template with {width}x{height} placeholders. A card needs a concrete size, pinned to Twitch's
    CDN exactly as `saas/api/twitch.py` already does for the signed-in path."""
    if not isinstance(url, str) or not url:
        return None
    sized = url.replace("{width}", "320").replace("{height}", "180")
    parts = httpx.URL(sized) if "://" in sized else None
    if parts is None or parts.scheme != "https" or parts.host != "static-cdn.jtvnw.net" or not parts.path:
        return None
    return sized


class TwitchGraphQL:
    """Public metadata reader. One short-lived client per call keeps this independent of the auth client in app state."""

    def __init__(self, client: httpx.Client | None = None, timeout: float = 6.0):
        self._client = client
        self._timeout = timeout

    def lookup(self, video_id: str) -> PublicVod:
        if not VOD_ID.fullmatch(video_id):
            raise ValueError("A Twitch recording id is required.")
        payload = {"query": QUERY, "variables": {"id": video_id}}
        headers = {"Client-Id": PUBLIC_CLIENT_ID, "Content-Type": "application/json"}
        try:
            if self._client is not None:
                response = self._client.post(GQL_URL, json=payload, headers=headers, timeout=self._timeout)
            else:
                with httpx.Client(timeout=self._timeout, trust_env=False) as client:
                    response = client.post(GQL_URL, json=payload, headers=headers)
        except httpx.HTTPError as error:
            raise VodLookupFailed("Twitch could not be reached.") from error
        if response.status_code != 200:
            raise VodLookupFailed("Twitch did not answer the recording lookup.")
        try:
            body = response.json()
        except ValueError as error:
            raise VodLookupFailed("Twitch answered with something unreadable.") from error
        # A GraphQL error object means the query itself was rejected, which is a fault rather than a missing video.
        if not isinstance(body, dict) or body.get("errors"):
            raise VodLookupFailed("Twitch rejected the recording lookup.")
        video = (body.get("data") or {}).get("video")
        if video is None:
            raise VodUnavailable("That recording is unavailable, expired or private.")
        if not isinstance(video, dict):
            raise VodLookupFailed("Twitch answered with something unreadable.")
        title = video.get("title")
        length = video.get("lengthSeconds")
        owner = video.get("owner") or {}
        if (not isinstance(title, str) or not title.strip() or not isinstance(length, int) or length < 1
                or video.get("broadcastType") != "ARCHIVE" or not isinstance(owner, dict)):
            raise VodUnavailable("That recording is not a finished broadcast.")
        login = owner.get("login") if isinstance(owner.get("login"), str) else ""
        name = owner.get("displayName") if isinstance(owner.get("displayName"), str) else ""
        # `publishedAt` is when the recording went public; `createdAt` is when the stream started. Either is a
        # better answer than none, so fall back rather than dropping the field.
        recorded = video.get("publishedAt") or video.get("createdAt")
        return PublicVod(video_id=video_id, title=title.strip()[:200], duration_seconds=length,
                         broadcaster_login=login[:100], broadcaster_name=name[:100],
                         thumbnail_url=_thumbnail(video.get("previewThumbnailURL")),
                         recorded_at=recorded if isinstance(recorded, str) else None)


class MetadataLimiter:
    """A token bucket per client address.

    This is the first route in the API that answers without a session, so it needs a bound that does not depend on one.
    Kept deliberately small and in-process: it exists to stop a single visitor turning the server into a rate-limit victim
    for Twitch, not to be a distributed quota.
    """

    def __init__(self, capacity: int = 12, per_seconds: float = 60.0, max_addresses: int = 4096):
        self.capacity = capacity
        self.per_seconds = per_seconds
        self.max_addresses = max_addresses
        self._seen: dict[str, tuple[float, float]] = {}

    def take(self, address: str, now: float) -> bool:
        tokens, last = self._seen.get(address, (float(self.capacity), now))
        refilled = min(float(self.capacity), tokens + (now - last) * (self.capacity / self.per_seconds))
        if refilled < 1.0:
            self._seen[address] = (refilled, now)
            return False
        self._seen[address] = (refilled - 1.0, now)
        if len(self._seen) > self.max_addresses:
            # Drop the least recently seen address rather than growing without bound.
            oldest = min(self._seen, key=lambda key: self._seen[key][1])
            self._seen.pop(oldest, None)
        return True
