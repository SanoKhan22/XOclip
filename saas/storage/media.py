"""Verification of the initial pilot's MP4 upload format."""

import json
import subprocess
from decimal import Decimal, InvalidOperation, ROUND_CEILING


class ProbeUnavailable(Exception):
    """Media inspection could not be completed."""


def has_mp4_header(header: bytes) -> bool:
    if len(header) < 16 or header[4:8] != b"ftyp":
        return False
    major = header[8:12]
    return major in {b"isom", b"avc1", b"mp41", b"mp42", b"dash", b"M4V "} or (
        len(major) == 4 and major[:3] == b"iso" and major[3:4] in b"23456789"
    )


# Naming fields inside `stream=...` DROPS side_data_list to a list of empty objects, and `stream_side_data=rotation` is
# not a valid selector at all - ffprobe answers an empty document rather than erroring. Either mistake makes rotation read
# as 0, which is exactly the silent wrong-axis crop this probe exists to prevent. The whole stream object is requested
# instead: the probe runs once per source, so a few extra kilobytes is a fair price for reading the display matrix.
PROBE_ENTRIES = "format=duration:stream"


def _run_probe(source, etag, entries, timeout):
    """The one ffprobe invocation, shared so its safety flags cannot drift between callers."""
    protocols = "https,tls,tcp" if etag else "file"
    headers = ["-tls_verify", "1", "-headers", f"If-Match: {etag}\r\n"] if etag else []
    try:
        result = subprocess.run(
            ["ffprobe", "-v", "error", "-protocol_whitelist", protocols,
             "-enable_drefs", "0", "-use_absolute_path", "0", "-f", "mov", *headers,
             "-analyzeduration", "3000000", "-probesize", "3000000", "-max_alloc", "67108864",
             "-show_entries", entries,
             "-of", "json",
             "-i", str(source)],
            capture_output=True, timeout=timeout, check=False,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise ProbeUnavailable from exc
    if result.returncode:
        network_errors = (b"http error", b"server returned", b"failed to resolve", b"connection ",
                          b"input/output error", b"timed out", b"tls", b"certificate", b"end of file")
        if etag and any(message in result.stderr.lower() for message in network_errors):
            raise ProbeUnavailable
        return None
    return json.loads(result.stdout)


def probe_media(source, *, etag=None) -> "MediaProbe | None":
    """Everything the compositor needs, in one call.

    Separate from `probe_mp4` so the existing duration-only path keeps its exact behaviour: that function gates uploads and
    changing what it returns would be a silent behaviour change for the ingest flow.
    """
    document = _run_probe(source, etag, PROBE_ENTRIES, 20)
    if document is None:
        return None
    return parse_probe(document)


def probe_mp4(source, *, etag=None) -> int | None:
    # The remote input is a presigned R2 URL. Embedded references to other media stay disabled.
    protocols = "https,tls,tcp" if etag else "file"
    headers = ["-tls_verify", "1", "-headers", f"If-Match: {etag}\r\n"] if etag else []
    try:
        result = subprocess.run(
            ["ffprobe", "-v", "error", "-protocol_whitelist", protocols,
             "-enable_drefs", "0", "-use_absolute_path", "0", "-f", "mov", *headers,
             "-analyzeduration", "3000000", "-probesize", "3000000", "-max_alloc", "67108864",
             "-show_entries", "format=duration:stream=codec_type,width,height,duration:stream_disposition=attached_pic",
             "-of", "json",
             "-i", str(source)],
            capture_output=True, timeout=15, check=False,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise ProbeUnavailable from exc
    if result.returncode:
        network_errors = (b"http error", b"server returned", b"failed to resolve", b"connection ",
                          b"input/output error", b"timed out", b"tls", b"certificate", b"end of file")
        if etag and any(message in result.stderr.lower() for message in network_errors):
            raise ProbeUnavailable
        return None

    document = json.loads(result.stdout)
    streams = document.get("streams", [])
    video = any(stream.get("codec_type") == "video" and not stream.get("disposition", {}).get("attached_pic")
                and stream.get("width", 0) > 0 and stream.get("height", 0) > 0 for stream in streams)
    if not video or not any(stream.get("codec_type") == "audio" for stream in streams):
        return None

    try:
        durations = [Decimal(document.get("format", {}).get("duration", "NaN"))]
        durations.extend(Decimal(stream["duration"]) for stream in streams
                         if stream.get("duration") not in (None, "N/A"))
    except InvalidOperation:
        return None
    if any(not duration.is_finite() or duration < 0 for duration in durations) or durations[0] == 0:
        return None
    seconds = max(durations).to_integral_value(rounding=ROUND_CEILING)
    return int(seconds) if seconds <= 2_147_483_647 else None

from dataclasses import dataclass


@dataclass(frozen=True)
class MediaProbe:
    """What we actually know about a source, rather than what we assume.

    `oriented_width`/`oriented_height` are the DISPLAY dimensions: a phone video stored as 1080x1920 with a 90-degree
    display matrix shows as 1920x1080, and every crop, aspect and canvas calculation downstream must use those or it will
    cut from the wrong axis.
    """

    width: int
    height: int
    rotation: int
    duration_seconds: float | None
    frame_rate: float | None
    variable_frame_rate: bool
    has_audio: bool

    @property
    def oriented_width(self) -> int:
        return self.height if self.rotation in (90, 270) else self.width

    @property
    def oriented_height(self) -> int:
        return self.width if self.rotation in (90, 270) else self.height

    def as_dict(self) -> dict:
        """The record stored on the source row. The ORIENTED size, not the stored one, because every consumer downstream
        wants the display size and a second place to remember the swap is a second place to get it wrong."""
        return {
            "oriented_width": self.oriented_width,
            "oriented_height": self.oriented_height,
            "rotation": self.rotation,
            "frame_rate": self.frame_rate,
            "variable_frame_rate": self.variable_frame_rate,
            "has_audio": self.has_audio,
            "duration_seconds": self.duration_seconds,
        }


def _rate(value) -> float | None:
    """ffprobe reports frame rates as a fraction, e.g. "30000/1001"."""
    if not isinstance(value, str) or not value:
        return None
    try:
        if "/" in value:
            numerator, denominator = value.split("/", 1)
            denominator = float(denominator)
            if denominator == 0:
                return None
            return float(numerator) / denominator
        return float(value)
    except (ValueError, ZeroDivisionError):
        return None


def _rotation(stream: dict) -> int:
    """Rotation from the display matrix, normalised to 0/90/180/270.

    ffprobe reports it as a side_data entry, and it is negative for clockwise rotation, so -90 is a normalised 90.
    """
    for entry in stream.get("side_data_list") or []:
        value = entry.get("rotation")
        if value is None:
            continue
        try:
            return int(round(float(value))) % 360
        except (TypeError, ValueError):
            continue
    return 0


def parse_probe(document: dict) -> MediaProbe | None:
    """Turn an ffprobe payload into the facts the compositor needs.

    Returns None when there is no usable video stream: an audio-only or corrupt upload cannot become a clip, and failing
    here is much cheaper than failing mid-render.
    """
    streams = document.get("streams") or []
    video = next((stream for stream in streams
                  if stream.get("codec_type") == "video"
                  and not (stream.get("disposition") or {}).get("attached_pic")
                  and (stream.get("width") or 0) > 0 and (stream.get("height") or 0) > 0), None)
    if video is None:
        return None

    duration = None
    raw_duration = (document.get("format") or {}).get("duration")
    if raw_duration not in (None, "", "N/A"):
        try:
            duration = float(raw_duration)
        except (TypeError, ValueError):
            duration = None

    nominal = _rate(video.get("r_frame_rate"))
    average = _rate(video.get("avg_frame_rate"))
    # A VFR source has a nominal rate that does not match its average; the time map assumes uniform timing, so this has
    # to be known rather than discovered as drift.
    variable = bool(nominal and average and abs(nominal - average) > 0.5)

    return MediaProbe(
        width=int(video["width"]),
        height=int(video["height"]),
        rotation=_rotation(video),
        duration_seconds=duration,
        frame_rate=average or nominal,
        variable_frame_rate=variable,
        has_audio=any(stream.get("codec_type") == "audio" for stream in streams),
    )
