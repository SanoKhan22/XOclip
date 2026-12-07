"""Which service a pasted link belongs to, and the URL that may be fetched for it.

G1.3 asks for provider adapters in batches. Before a provider can be fetched it has to be recognised, and that
recognition has to be strict on two points:

1. **Only a recording is a source.** A channel page is a live stream, a playlist is many videos, and a folder is
   not a video at all. Each is refused rather than guessed at, because guessing would either fail later in the
   worker or -- worse -- quietly import something the person did not paste.

2. **The URL handed to the downloader is rebuilt here from a reference, never taken from the request.** That is
   the rule `twitch_source.py` already follows ("Construct the public VOD URL here so browser-supplied media URLs
   cannot reach yt-dlp"), and it is the reason `MediaSource` validates its reference on construction: the
   reference is interpolated into a URL, so a reference containing `?`, `#`, `/` or whitespace could otherwise
   change which resource is fetched.

Adding a provider means adding one regex and one `media_url` branch, not editing every call site.
"""

import re
from dataclasses import dataclass
from enum import Enum


class SourceKind(str, Enum):
    """The services XOclip can import a recording from.

    These are the stored `source_kind` values, so they must stay stable; migration 0021 constrains the column.
    """

    twitch_vod = "twitch_vod"
    youtube = "youtube"
    google_drive = "google_drive"


# A reference is interpolated into a URL, so it is restricted to the character set each service actually uses.
_SAFE_REF = re.compile(r"[A-Za-z0-9_-]{1,64}", re.ASCII)
_TWITCH_ID = re.compile(r"[0-9]{1,24}", re.ASCII)
_YOUTUBE_ID = re.compile(r"[A-Za-z0-9_-]{11}", re.ASCII)
_DRIVE_ID = re.compile(r"[A-Za-z0-9_-]{10,64}", re.ASCII)

_TWITCH_LINK = re.compile(
    r"^https?://(?:www\.|m\.)?twitch\.tv/videos/([0-9]{1,24})/?(?:[?#].*)?$", re.I | re.ASCII)
_YOUTUBE_WATCH = re.compile(
    r"^https?://(?:www\.|m\.)?youtube\.com/watch\?[^#]*\bv=([A-Za-z0-9_-]{11})\b", re.I | re.ASCII)
_YOUTUBE_SHORT = re.compile(
    r"^https?://(?:www\.)?youtu\.be/([A-Za-z0-9_-]{11})\b", re.I | re.ASCII)
_YOUTUBE_SHORTS = re.compile(
    r"^https?://(?:www\.|m\.)?youtube\.com/shorts/([A-Za-z0-9_-]{11})\b", re.I | re.ASCII)
_YOUTUBE_EMBED = re.compile(
    r"^https?://(?:www\.)?youtube(?:-nocookie)?\.com/embed/([A-Za-z0-9_-]{11})\b", re.I | re.ASCII)
_DRIVE_FILE = re.compile(
    r"^https?://drive\.google\.com/file/d/([A-Za-z0-9_-]{10,64})/", re.I | re.ASCII)
_DRIVE_OPEN = re.compile(
    r"^https?://drive\.google\.com/(?:open|uc)\?(?:[^#]*&)?id=([A-Za-z0-9_-]{10,64})\b", re.I | re.ASCII)


@dataclass(frozen=True)
class MediaSource:
    """A recognised recording: which service it is on, and its reference there."""

    kind: SourceKind
    ref: str

    def __post_init__(self):
        # Checked at construction so no later code has to remember to check. See the module docstring.
        try:
            pattern = SourceKind(self.kind) and {
                SourceKind.twitch_vod: _TWITCH_ID,
                SourceKind.youtube: _YOUTUBE_ID,
                SourceKind.google_drive: _DRIVE_ID,
            }[SourceKind(self.kind)]
        except (KeyError, ValueError):
            raise ValueError("Unknown source kind.") from None
        if not pattern.fullmatch(self.ref or ""):
            raise ValueError("That reference cannot be used to build a download URL.")
        if not _SAFE_REF.fullmatch(self.ref):
            raise ValueError("That reference cannot be used to build a download URL.")


def identify(link: str | None) -> MediaSource | None:
    """The recording a link names, or `None` when it names something that is not one.

    `None` is the honest answer for a channel page, a playlist, a folder, an unsupported service or junk: the
    caller turns it into a refusal with its own sentence rather than a fetch that fails later.
    """
    text = (link or "").strip()
    if not text:
        return None
    for pattern, kind in (
        (_TWITCH_LINK, SourceKind.twitch_vod),
        (_YOUTUBE_WATCH, SourceKind.youtube),
        (_YOUTUBE_SHORT, SourceKind.youtube),
        (_YOUTUBE_SHORTS, SourceKind.youtube),
        (_YOUTUBE_EMBED, SourceKind.youtube),
        (_DRIVE_FILE, SourceKind.google_drive),
        (_DRIVE_OPEN, SourceKind.google_drive),
    ):
        match = pattern.match(text)
        if match:
            try:
                return MediaSource(kind, match.group(1))
            except ValueError:
                return None
    # A bare numeric id is a Twitch video: the hosted routes already accept this form.
    if _TWITCH_ID.fullmatch(text):
        return MediaSource(SourceKind.twitch_vod, text)
    return None


def media_url(source: MediaSource) -> str:
    """The URL to fetch for a recognised recording.

    Built from the reference rather than echoed from the request, so what the downloader fetches is always a
    page on the service's own domain for exactly the recording that was recognised.
    """
    if source.kind is SourceKind.twitch_vod:
        return f"https://www.twitch.tv/videos/{source.ref}"
    if source.kind is SourceKind.youtube:
        return f"https://www.youtube.com/watch?v={source.ref}"
    if source.kind is SourceKind.google_drive:
        # `uc?export=download` answers with bytes; the browser share link renders a page instead.
        return f"https://drive.google.com/uc?export=download&id={source.ref}"
    raise ValueError("Unknown source kind.")
