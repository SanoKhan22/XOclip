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
