"""Prepare a bounded, verified MP4 from an authorized Twitch recording."""

import re
import subprocess
from pathlib import Path

from saas.storage.media import probe_mp4


class TwitchSourceUnavailable(Exception):
    """The recording could not be prepared as a complete source."""


def prepare_twitch_source(
    video_id: str, directory: Path, *, expected_seconds: int, max_seconds: int, timeout: int = 180,
) -> tuple[Path, int]:
    if not re.fullmatch(r"[0-9]{1,24}", video_id, re.ASCII):
        raise ValueError("A Twitch video ID is required.")
    if not 0 < expected_seconds <= max_seconds:
        raise ValueError("The indicated video duration exceeds the import limit.")

    target = directory / "source.mp4"
    if target.exists():
        raise ValueError("Use a fresh scratch directory for the import.")
    try:
        # Use a canonical provider URL. Never follow a browser-supplied media or playlist URL.
        subprocess.run(
            ["yt-dlp", "--ignore-config", "--no-playlist", "--no-progress",
             "--socket-timeout", "10", "--retries", "0", "--fragment-retries", "0",
             "--abort-on-unavailable-fragments", "--max-filesize", "512M",
             "-f", "best[height<=720]/worst", "--remux-video", "mp4",
             "-o", str(directory / "source.%(ext)s"), f"https://www.twitch.tv/videos/{video_id}"],
            check=True, timeout=timeout, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        if not target.is_file() or not 0 < target.stat().st_size <= 512 * 1024 * 1024:
            raise TwitchSourceUnavailable("The recording did not produce an MP4 within the upload size limit.")
        seconds = probe_mp4(str(target))
    except (OSError, subprocess.SubprocessError) as error:
        raise TwitchSourceUnavailable("Twitch media could not be downloaded in time.") from error
    if seconds is None or seconds > max_seconds or abs(seconds - expected_seconds) > 2:
        raise TwitchSourceUnavailable("The downloaded recording does not match the preview duration.")
    return target, seconds
