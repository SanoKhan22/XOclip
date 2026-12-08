"""The clean proxy a browser can actually composite over (Goals.md G3.1.2).

The editor currently plays the finished clip MP4: captions already burned in, nothing editable. To draw captions itself it
needs the *source* window, web-decodable, small enough to stream, and seekable without a stall.

Three properties matter and each is a specific flag:

- **`-ss` before `-i`** so ffmpeg seeks by keyframe in the container instead of decoding from the start. On a 40-minute
  VOD that is the difference between a proxy and a timeout.
- **dense keyframes** so a seek lands within a second rather than dragging through a ten-second GOP.
- **`+faststart`** so the browser can paint before the whole file arrives.

We never upscale: a source smaller than the cap is left at its own size, because blowing 480p up to 720p spends bytes
without adding detail.
"""

from __future__ import annotations

PROXY_HEIGHT = 720
KEYFRAME_SECONDS = 1
ASSUMED_FPS = 30


def _seconds(us: int) -> str:
    """ffmpeg wants seconds with a decimal; microseconds are the storage unit everywhere else."""
    return f"{us / 1_000_000:.3f}"


def proxy_key(workspace_id: str, attempt_id: str, clip_id: str,
              start_us: int, end_us: int, source_etag: str) -> str:
    """Content-addressed, so the same request twice is a cache hit rather than a second encode.

    The source etag is part of the identity on purpose: a re-ingest of the same filename produces different bytes, and
    serving the old proxy for the new source would be a wrong preview that looks like a bug in the editor.
    """
    # The etag can contain quotes and slashes; keep the key to safe characters.
    digest = source_etag.strip('"').replace("/", "_")[:40]
    return (f"workspaces/{workspace_id}/proxies/{attempt_id}/{clip_id}"
            f"/{start_us}-{end_us}-{digest}.mp4")


def proxy_command(source: str, output: str, start_us: int, end_us: int,
                  height: int = PROXY_HEIGHT) -> list[str]:
    """The ffmpeg invocation. Pure, so the flags can be asserted without running ffmpeg."""
    return [
        "ffmpeg", "-y", "-v", "error",
        # Input side: bounded seek, then the window length. Both are needed; -ss alone runs to the end of the file.
        "-ss", _seconds(start_us),
        "-i", source,
        "-t", _seconds(end_us - start_us),
        # A missing audio track must not fail the encode: a silent screen recording is still a valid clip.
        "-map", "0:v:0", "-map", "0:a:0?",
        # Never upscale. min() caps the height and -2 keeps the width even, which yuv420p requires.
        "-vf", f"scale=-2:'min({height}\\,ih)'",
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p",
        "-g", str(KEYFRAME_SECONDS * ASSUMED_FPS),
        "-c:a", "aac", "-b:a", "96k", "-ac", "2",
        "-movflags", "+faststart",
        output,
    ]


from enum import Enum


class ProxyOutcome(str, Enum):
    CACHED = "cached"
    BUILT = "built"


def build_proxy(store, key: str, source: str, start_us: int, end_us: int, scratch,
                *, runner=None) -> ProxyOutcome:
    """Encode the proxy if it is not already there, and publish it only if the encode produced something.

    Idempotent by design: the head check is the cache. A creator opening the same clip repeatedly, or seeking, must not
    pay for a second encode - that is the whole point of the content-addressed key.

    Publishing happens only after a non-empty output exists, because a stored empty object would be served by a later
    grant as a video that cannot play, which looks like corruption rather than a failed build.
    """
    from pathlib import Path

    if store.head_object_size(key):
        return ProxyOutcome.CACHED

    if runner is None:
        from studio.media import run as runner

    scratch = Path(scratch)
    output = scratch / (Path(key).name + ".proxy.mp4")
    try:
        runner(proxy_command(source, str(output), start_us, end_us), timeout=900)
        if not output.exists() or output.stat().st_size == 0:
            raise RuntimeError("The proxy encode produced no output.")
        store.put_artifact(key, output)
        return ProxyOutcome.BUILT
    finally:
        # A 40-minute source proxied repeatedly would otherwise fill the worker's disk.
        output.unlink(missing_ok=True)
