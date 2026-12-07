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

import os
import re
from pathlib import Path

_ID = re.compile(r"[A-Za-z0-9_-]{11}", re.ASCII)


def cookie_options() -> dict:
    """yt-dlp's `cookiefile` when a cookie file is configured and readable, otherwise nothing.

    YouTube refuses a datacenter IP on every download attempt with "Sign in to confirm you're not a bot". Cookies
    from a signed-in account are the durable fix, but the secret they come from is optional: a missing or misspelled
    path is a misconfiguration, and falling back to a plain attempt is better than failing every import or raising
    at startup. The path comes from the environment because Modal secrets are injected that way.
    """
    path = os.environ.get("XOCLIP_YOUTUBE_COOKIES")
    if not path or not os.path.isfile(path):
        return {}
    return {"cookiefile": path}


def watch_url(video_id: str) -> str:
    """The page to fetch, built from the reference only."""
    if not _ID.fullmatch(video_id or ""):
        raise ValueError("That is not a YouTube video reference.")
    return f"https://www.youtube.com/watch?v={video_id}"


# Measured on Modal, 2026-12-07, against a real video:
#
#   default web client  -> metadata OK (47 formats), download refused: "Sign in to confirm you're not a bot"
#   android             -> 4 progressive formats, download OK (4,222,507 bytes)
#   ios / mweb / tv_embedded / web_embedded -> "Requested format is not available"
#
# After roughly a dozen probes from the same egress IP, *every* client began answering the bot check, metadata
# included. So the client choice buys headroom, not immunity: a datacenter IP accumulates suspicion and the only
# durable answer is cookies from a signed-in account (or an upload).
#
# `android` is therefore the first attempt and the others are fallbacks, not alternatives.
PLAYER_CLIENT = "android"
#
# Two more clients were tried on 2026-12-07 and also fail, each differently, which is why the search is closed:
#   android_vr  -> metadata OK (4 formats), download 403 Forbidden
#   tv_samsung  -> "Requested format is not available"
#   web_creator -> "Please sign in"
#   web_music   -> "Video unavailable"
# Every client either refuses outright or serves bytes that are then rejected. There is no client-only path, so the
# remaining answer is cookies (see `cookie_options`) or an upload.


def video_format(height: int) -> str:
    """A selector that always ends in something with both picture and sound.

    The android client serves *progressive* formats (video and audio already muxed), so the DASH-style
    `bv*+ba` merge is the fallback rather than the default: asking for it first matched nothing and failed with
    "Requested format is not available". Bounded by height because an uncapped selector can pick 4K.
    """
    cap = max(144, min(int(height), 1080))
    return (f"b[height<={cap}][ext=mp4]"
            f"/b[height<={cap}]"
            f"/bv*[height<={cap}][vcodec^=avc1]+ba[ext=m4a]"
            f"/bv*[height<={cap}]+ba")


def _ydl(options: dict):
    import yt_dlp

    class _Quiet:
        def debug(self, message): pass
        def info(self, message): pass
        def warning(self, message): pass
        def error(self, message): pass

    return yt_dlp.YoutubeDL({
        "noplaylist": True, "quiet": True, "no_warnings": True, "logger": _Quiet(),
        "socket_timeout": 20, "extract_flat": "in_playlist", "playlistend": 1,
        "extractor_args": {"youtube": {"player_client": [PLAYER_CLIENT]}}, **cookie_options(), **options,
    })


def metadata(video_id: str, *, ydl=None) -> dict:
    """Title, duration, channel and poster without downloading anything.

    Tries each player client in turn. A single attempt is not reliable from a datacenter IP: which client answers
    changes with the IP's reputation, and one refusal says nothing about the video.
    """
    url = watch_url(video_id)
    info = None
    last: Exception | None = None
    for client in (PLAYER_CLIENT, "web", "android"):
        options = {"extractor_args": {"youtube": {"player_client": [client]}}}
        try:
            opener = ydl or (lambda opts, _o=options: _ydl({**_o, **opts}))
            with opener({}) as y:
                info = y.extract_info(url, download=False)
            break
        except Exception as error:  # noqa: BLE001 - one client's refusal is not the video's fault
            last = error
    if info is None:
        raise ValueError(f"YouTube would not describe this video. {last}") from last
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
        **cookie_options(),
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
