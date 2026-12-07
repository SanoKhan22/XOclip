"""Fetch a public YouTube video as an MP4 with audio.

YouTube serves no progressive stream: video and audio arrive separately (DASH) and have to be merged. The Twitch
path already does this with `bv*+ba`, and it works because the worker image installs ffmpeg. That merge is the one
step of this adapter that cannot be verified without the worker — it is exercised by `saas/workers/acquire.py` on
Modal, not by the tests here.

Two things learned by probing real videos rather than reading documentation:

1. **No progressive format exists.** Two different videos offered 47 and 48 formats; none carried both a height
   and an audio codec. A selector without `+ba` would produce a silent clip.
2. **A live stream reports `is_live`.** Importing one would fetch an endless stream, so it is refused before any
   bytes move rather than discovered halfway through a download.

The reference is validated before it is interpolated into a URL. Same rule as the other adapters: the URL given to
yt-dlp is built here, never taken from the request.
"""

import re
from pathlib import Path

_ID = re.compile(r"[A-Za-z0-9_-]{11}", re.ASCII)


def watch_url(video_id: str) -> str:
    """The page to fetch, built from the reference only."""
    if not _ID.fullmatch(video_id or ""):
        raise ValueError("That is not a YouTube video reference.")
    return f"https://www.youtube.com/watch?v={video_id}"


def video_format(height: int) -> str:
    """A format string that fetches video *and* audio so yt-dlp merges them.

    Bounded by height on purpose: without a cap yt-dlp can pick a 4K stream, which is slow to download and
    irrelevant for a vertical short.
    """
    cap = max(144, min(int(height), 1080))
    return (f"bv*[height<={cap}][vcodec^=avc1]+ba[ext=m4a]"
            f"/bv*[height<={cap}]+ba"
            f"/b[height<={cap}]")


def _ydl(options: dict):
    import yt_dlp

    class _Quiet:
        def debug(self, message): pass
        def info(self, message): pass
        def warning(self, message): pass
        def error(self, message): pass

    return yt_dlp.YoutubeDL({
        "noplaylist": True, "quiet": True, "no_warnings": True, "logger": _Quiet(),
        "socket_timeout": 20, "extract_flat": "in_playlist", "playlistend": 1, **options,
    })


def metadata(video_id: str, *, ydl=None) -> dict:
    """Title, duration, channel and poster without downloading anything."""
    url = watch_url(video_id)
    opener = ydl or _ydl
    with opener({}) as client:
        info = client.extract_info(url, download=False)
    duration = info.get("duration")
    return {
        "video_id": info.get("id") or video_id,
        "title": (info.get("title") or "").strip()[:200] or "YouTube video",
        "duration_seconds": int(duration) if isinstance(duration, (int, float)) and duration > 0 else 0,
        "uploader": (info.get("uploader") or info.get("channel") or "")[:100] or None,
        "thumbnail_url": info.get("thumbnail"),
        "is_live": bool(info.get("is_live")),
    }


def prepare_youtube_source(
    video_id: str, directory: Path, *, expected_seconds: int, max_seconds: int, timeout: int = 300,
    start_seconds: int | None = None, end_seconds: int | None = None, prober=None,
) -> tuple[Path, int]:
    """Download the video (or the requested window) and verify its length.

    The signature matches `prepare_twitch_source` so `acquire()` can choose between them by source kind.
    """
    from saas.storage.media import ProbeUnavailable, probe_mp4
    read_duration = prober or probe_mp4

    if type(expected_seconds) is not int or expected_seconds < 1:
        raise ValueError("A verified video duration is required.")
    selected = expected_seconds
    ranged = start_seconds is not None or end_seconds is not None
    if ranged:
        if (type(start_seconds) is not int or type(end_seconds) is not int
                or not 0 <= start_seconds < end_seconds <= expected_seconds):
            raise ValueError("Choose start and end times within the video.")
        selected = end_seconds - start_seconds
    if not 0 < selected <= max_seconds:
        raise ValueError("The indicated video duration exceeds the import limit.")

    target = directory / "source.mp4"
    if target.exists():
        raise ValueError("Use a fresh scratch directory for the import.")

    options = {
        "format": video_format(720),
        "merge_output_format": "mp4",
        "remux_video": "mp4",
        "outtmpl": str(directory / "source.%(ext)s"),
        "max_filesize": 512 * 1024 * 1024,
        "retries": 0,
        "fragment_retries": 0,
    }
    if ranged:
        # yt-dlp can seek and cut in one pass, which avoids downloading the parts outside the window. It still
        # needs ffmpeg for the cut, exactly like the merge above.
        from yt_dlp.utils import download_range_func

        options["download_ranges"] = download_range_func(None, [(start_seconds, end_seconds)])
        options["force_keyframes_at_cuts"] = True

    try:
        with _ydl(options) as client:
            client.download([watch_url(video_id)])
    except Exception as error:  # noqa: BLE001 - every yt-dlp failure is the same answer to the caller
        message = str(error)
        if "ffmpeg" in message.lower():
            raise ValueError("This worker cannot merge YouTube audio and video.") from error
        if "sign in" in message.lower() or "bot" in message.lower():
            raise ValueError("YouTube asked this server to verify it is not a bot. Try again later.") from error
        raise ValueError("YouTube media could not be prepared.") from error

    produced = sorted((p for p in directory.glob("source.*") if p.suffix not in (".part", ".ytdl")),
                      key=lambda p: p.stat().st_size, reverse=True)
    if not produced or produced[0].stat().st_size == 0:
        raise ValueError("YouTube media could not be prepared.")
    produced[0].replace(target)

    try:
        seconds = read_duration(str(target))
    except ProbeUnavailable as error:
        raise ValueError("YouTube sent something that is not an MP4.") from error
    if seconds is None or seconds > max_seconds or abs(seconds - selected) > 2:
        raise ValueError("The downloaded media does not match the requested duration.")
    return target, seconds
