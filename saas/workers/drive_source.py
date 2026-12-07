"""Fetch a public Google Drive file as an MP4.

Public share links only: no OAuth, no Google Cloud project. A link the caller cannot read answers with an HTML
sign-in or request-access page and is refused, which is the honest outcome -- the alternative would be saving a
web page as `.mp4` and failing later with a confusing probe error.

Two details were found by testing against a real file rather than by reading the documentation:

1. `uc?export=download` answers a **303 redirect** to the actual bytes. A range request sent to the first URL is
   ignored, so redirects have to be followed before the Range header means anything.
2. Large files (roughly over 100 MB) can answer with an HTML "can't scan this file for viruses" interstitial that
   carries a `confirm` token. That path is implemented below from Drive's documented flow but **has not been
   exercised**, because no file that large was available to test with. It is marked as such rather than assumed.
"""

import re
import struct
import subprocess
from pathlib import Path

import httpx

UA = "XOClip/1.0 (public file import)"
_ID = re.compile(r"[A-Za-z0-9_-]{10,64}", re.ASCII)
_TIMEOUT = httpx.Timeout(connect=10.0, read=120.0, write=30.0, pool=10.0)


# A duration read from a header is checked against this before it is believed. Eight hours is far past the import
# limit, so anything larger is a misparse rather than a very long video.
_MAX_PLAUSIBLE_SECONDS = 8 * 3600


def duration_from_header(head: bytes) -> float | None:
    """Seconds from an MP4 `moov/mvhd` box, or None when the header is not in the bytes given.

    None is the honest answer for a file whose `moov` sits at the end: the caller then uses the declared duration
    instead of a guess. Both `mvhd` versions are handled, because reading the 64-bit one as 32-bit would produce a
    wrong number rather than an error.
    """
    index = head.find(b"mvhd")
    if index < 0 or index + 20 > len(head):
        return None
    version = head[index + 4]
    try:
        if version == 1:
            if index + 36 > len(head):
                return None
            timescale, duration = struct.unpack(">IQ", head[index + 24:index + 36])
        else:
            timescale, duration = struct.unpack(">II", head[index + 16:index + 24])
    except struct.error:
        return None
    if not timescale or not duration:
        return None
    seconds = duration / timescale
    if not 0 < seconds <= _MAX_PLAUSIBLE_SECONDS:
        return None
    return round(seconds, 2)


def head_duration(file_id: str, *, budget: int = 256 * 1024) -> float | None:
    """Ask Drive only for the first `budget` bytes and read the duration out of them.

    A full download to learn a duration would make the preflight slow and cost the file's whole transfer for every
    settled keystroke. Measured against the owner's real file, `moov` arrived at byte 36.
    """
    url = direct_url(file_id)
    with httpx.Client(follow_redirects=True, timeout=_TIMEOUT, headers={"User-Agent": UA}) as client:
        response = client.get(url, headers={"Range": f"bytes=0-{budget - 1}"})
        if response.status_code not in (200, 206):
            return None
        return duration_from_header(response.content)


def direct_url(file_id: str) -> str:
    """The URL that answers with bytes, built from the reference only."""
    if not _ID.fullmatch(file_id or ""):
        raise ValueError("That is not a Google Drive file reference.")
    return f"https://drive.google.com/uc?export=download&id={file_id}"


def looks_like_html(body: bytes, content_type: str | None) -> bool:
    """Whether a response is a web page rather than media.

    Checked on both the header and the first bytes, because Drive has answered with `text/html` for a permission
    page and with a generic content type for others; believing either alone would let a page be saved as a video.
    """
    if content_type and "text/html" in content_type.lower():
        return True
    head = body[:512].lstrip().lower()
    return head.startswith(b"<!doctype html") or head.startswith(b"<html")


def _range_honoured(status: int, content_range: str | None) -> bool:
    """A ranged fetch only counts when the server says it served a range."""
    return status == 206 and bool(content_range)


def _confirm_token(body: bytes) -> str | None:
    """The `confirm` value of the large-file interstitial, if this response is one."""
    if not looks_like_html(body, None):
        return None
    match = re.search(rb'confirm=([0-9A-Za-z_-]+)', body) or re.search(rb'name="confirm"\s+value="([0-9A-Za-z_-]+)"', body)
    return match.group(1).decode("ascii", "ignore") if match else None


def prepare_drive_source(
    file_id: str, directory: Path, *, expected_seconds: int, max_seconds: int, timeout: int = 180,
    start_seconds: int | None = None, end_seconds: int | None = None, prober=None,
) -> tuple[Path, int]:
    """Download the file (or the requested part of it) and return the path and its measured length.

    The signature matches `prepare_twitch_source` on purpose: `acquire()` swaps one for the other without knowing
    which service it is talking to.
    """
    from saas.storage.media import ProbeUnavailable, probe_mp4
    read_duration = prober or probe_mp4

    if type(expected_seconds) is not int or expected_seconds < 1:
        raise ValueError("A verified recording duration is required.")
    selected = expected_seconds
    ranged = start_seconds is not None or end_seconds is not None
    if ranged:
        if (type(start_seconds) is not int or type(end_seconds) is not int
                or not 0 <= start_seconds < end_seconds <= expected_seconds):
            raise ValueError("Choose start and end times within the recording.")
        selected = end_seconds - start_seconds
    if not 0 < selected <= max_seconds:
        raise ValueError("The indicated video duration exceeds the import limit.")

    target = directory / "source.mp4"
    if target.exists():
        raise ValueError("Use a fresh scratch directory for the import.")
    url = direct_url(file_id)

    with httpx.Client(follow_redirects=True, timeout=_TIMEOUT, headers={"User-Agent": UA}) as client:
        # One short probe decides between "bytes", "a page", and "the large-file interstitial". The first request
        # asks for a single byte so a permission page costs nothing.
        probe = client.get(url, headers={"Range": "bytes=0-0"})
        body = probe.content
        if looks_like_html(body, probe.headers.get("content-type")):
            token = _confirm_token(body)
            if token is None:
                raise ValueError("That Drive file is not public. Share it with anyone who has the link.")
            # Documented large-file flow. NOT exercised: no file over the scan threshold was available to test.
            url = f"{url}&confirm={token}"
            probe = client.get(url, headers={"Range": "bytes=0-0"})

        # A byte range cannot be derived from seconds without knowing the bitrate, so a ranged import fetches the
        # file and cuts it with ffmpeg afterwards. That costs the download of the whole file, which is the honest
        # trade: Drive offers no time-addressed endpoint. The cut is verified against the expected length below.
        with client.stream("GET", url) as response:
            if response.status_code not in (200, 206):
                raise ValueError("Drive would not send this file.")
            first = b""
            with target.open("wb") as handle:
                for chunk in response.iter_bytes():
                    if not first:
                        first = chunk[:512]
                        if looks_like_html(first, response.headers.get("content-type")):
                            raise ValueError("That Drive file is not public. Share it with anyone who has the link.")
                    handle.write(chunk)

    try:
        seconds = read_duration(str(target))
    except ProbeUnavailable as error:
        raise ValueError("Drive sent something that is not an MP4.") from error
    if seconds is None:
        raise ValueError("Drive sent a file with no readable duration.")
    if not ranged:
        if seconds > max_seconds or abs(seconds - selected) > 2:
            raise ValueError("The downloaded media does not match the requested duration.")
        return target, seconds

    # Ranged import: cut the window out of the downloaded file. `-ss` before `-i` seeks instead of decoding.
    cut = directory / "window.mp4"
    command = ["ffmpeg", "-v", "error", "-y", "-ss", str(start_seconds), "-to", str(end_seconds),
               "-i", str(target), "-c", "copy", "-movflags", "+faststart", str(cut)]
    completed = subprocess.run(command, capture_output=True, timeout=timeout)
    if completed.returncode != 0 or not cut.is_file() or cut.stat().st_size == 0:
        raise ValueError("Drive media could not be trimmed to the requested window.")
    try:
        window_seconds = read_duration(str(cut))
    except ProbeUnavailable as error:
        raise ValueError("The trimmed Drive window could not be read.") from error
    if window_seconds is None or abs(window_seconds - selected) > 2:
        raise ValueError("The trimmed Drive window does not match the requested duration.")
    target.unlink(missing_ok=True)
    cut.replace(target)
    return target, window_seconds
