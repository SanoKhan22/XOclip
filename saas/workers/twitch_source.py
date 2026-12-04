"""Prepare and verify an MP4 from an accessible Twitch recording."""

import os
import re
import signal
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

from saas.storage.media import ProbeUnavailable, probe_mp4


class TwitchSourceUnavailable(Exception):
    """The recording could not be prepared as a complete source."""


def _download(command: list[str], timeout: int) -> None:
    # The hosted worker runs on Linux. Stop FFmpeg descendants along with yt-dlp.
    with subprocess.Popen(command, start_new_session=True, stdin=subprocess.DEVNULL,
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as process:
        try:
            status = process.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            raise
        if status:
            raise subprocess.CalledProcessError(status, command)


def prepare_twitch_source(
    video_id: str, directory: Path, *, expected_seconds: int, max_seconds: int, timeout: int = 180,
    start_seconds: int | None = None, end_seconds: int | None = None,
) -> tuple[Path, int]:
    if not re.fullmatch(r"[0-9]{1,24}", video_id, re.ASCII):
        raise ValueError("A Twitch video ID is required.")
    if type(expected_seconds) is not int or expected_seconds < 1:
        raise ValueError("A verified recording duration is required.")
    selected_seconds = expected_seconds
    output_format = "best[height<=720]/worst"
    section = []
    if start_seconds is not None or end_seconds is not None:
        if (type(start_seconds) is not int or type(end_seconds) is not int
                or not 0 <= start_seconds < end_seconds <= expected_seconds):
            raise ValueError("Choose start and end times within the recording.")
        from studio.media import _video_format

        selected_seconds = end_seconds - start_seconds
        output_format = _video_format(720)
        # These are the yt-dlp range and exact-cut options used by Studio.
        section = ["--download-sections", f"*{start_seconds}-{end_seconds}", "--force-keyframes-at-cuts"]
    if not 0 < selected_seconds <= max_seconds:
        raise ValueError("The indicated video duration exceeds the import limit.")

    target = directory / "source.mp4"
    if target.exists():
        raise ValueError("Use a fresh scratch directory for the import.")
    try:
        with TemporaryDirectory(prefix="twitch-", dir=directory) as work:
            scratch = Path(work)
            staged = scratch / target.name
            # Construct the public VOD URL here so browser-supplied media URLs cannot reach yt-dlp.
            _download(
                ["yt-dlp", "--ignore-config", "--no-playlist", "--no-progress",
                 "--socket-timeout", "10", "--retries", "0", "--fragment-retries", "0",
                 "--abort-on-unavailable-fragments", "--max-filesize", "512M",
                 "-f", output_format, "--merge-output-format", "mp4", "--remux-video", "mp4",
                 *section, "-o", str(scratch / "source.%(ext)s"), f"https://www.twitch.tv/videos/{video_id}"],
                timeout,
            )
            if not staged.is_file() or not 0 < staged.stat().st_size <= 512 * 1024 * 1024:
                raise TwitchSourceUnavailable("The recording did not produce an MP4 within the upload size limit.")
            seconds = probe_mp4(str(staged))
            tolerance = 1 if section else 2
            if seconds is None or seconds > max_seconds or abs(seconds - selected_seconds) > tolerance:
                raise TwitchSourceUnavailable("The downloaded media does not match the requested duration.")
            staged.replace(target)
    except (OSError, ProbeUnavailable, subprocess.SubprocessError) as error:
        raise TwitchSourceUnavailable("Twitch media could not be prepared. Upload an MP4 instead.") from error
    return target, seconds
