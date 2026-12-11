"""Downloads and interchange (Goals.md G3.4).

Three formats, and one deliberate omission.

**SRT** is the format a creator actually uses: every editor imports it, and it is the caption track for anything we hand
over. Timings are in **output** time, because that is the clip being described - a cue at 2.0 s must be at 2.0 s of the
delivered file, not of the original recording.

**FCP7 XML (xmeml v4)** is the interchange package: a sequence listing the rendered video and an extracted audio track, so
a clip opens in an NLE rather than only playing in a browser.

**What is deliberately absent.** OpusClip's package also carries one webp/gif per caption phrase, because their preview is
a compositor that draws phrases as images. Ours burns captions inside ffmpeg with an ASS filter, so we have no per-phrase
images to hand over. Generating stand-ins would be a picture of a feature we do not have, so the package does not claim
them. The same reasoning removes their DaVinci-specific SRT variant: it exists for a quirk we have no evidence about, and
a second SRT that differs for no reason is worse than one.

Everything here is a pure function of the document, the words and a duration, so the formats can be tested without ffmpeg.
Building the zip needs the rendered file and lives on the worker.
"""
from __future__ import annotations

import re
import xml.etree.ElementTree as ET
from dataclasses import dataclass

from saas.api.timemap import TimeMap

US = 1_000_000

# SRT has no tolerance for ambiguity: a cue must be at least a millisecond long, and it must not run backwards. Both are
# clamped rather than refused, because a caption that comes out slightly short is better than an export that fails.
MIN_CUE_US = 10_000

# Characters that cannot appear in a filename on one platform or another. Replaced rather than stripped so two different
# titles cannot collapse onto the same name.
UNSAFE_IN_NAME = re.compile(r'[<>:"/\\|?*\x00-\x1f]')


def srt_time(us: int) -> str:
    """`00:01:02,345` - the comma is required; some players accept a dot and many do not."""
    us = max(0, us)
    hours, rest = divmod(us, 3600 * US)
    minutes, rest = divmod(rest, 60 * US)
    seconds, micros = divmod(rest, US)
    return f"{hours:02d}:{minutes:02d}:{seconds:02d},{micros // 1000:03d}"


@dataclass(frozen=True)
class Cue:
    start_us: int
    end_us: int
    text: str


def cues_from_document(document: dict, words: list[dict], max_gap_us: int = 700_000) -> list[Cue]:
    """Phrases in output time, from the transcript and the edit document.

    One cue per phrase rather than per word: a word-by-word SRT is unreadable and every editor re-flows it badly. A phrase
    ends at a pause long enough to be a sentence break, which is the same threshold the editor's pause chips use.

    Words the document hides are skipped, because a caption track that contains words the clip does not say is a subtitle
    for a different video. Corrections are applied for the same reason.
    """
    if not words:
        return []

    time_map = TimeMap(document)
    # `.get` rather than `[...]`: a document that came from `from_clip` always carries both, but one reconstructed from
    # older stored JSON may not, and a missing key here must not abort an export.
    captions = document.get("captions") or {}
    hidden = set(captions.get("hidden") or [])
    corrected = captions.get("text") or {}

    placed: list[tuple[int, int, str]] = []
    for word in sorted(words, key=lambda w: w["s"]):
        if word["id"] in hidden:
            continue
        text = corrected.get(word["id"], word["w"])
        if not text.strip():
            continue
        start = time_map.source_to_output(round(word["s"] * US))
        end = time_map.source_to_output(round(word["e"] * US))
        if start is None:
            # The word's onset was cut away. A word that only partly survives still belongs to the clip.
            if end is None:
                continue
            start = max(0, end - MIN_CUE_US)
        if end is None:
            end = start + MIN_CUE_US
        placed.append((start, max(end, start + MIN_CUE_US), text))

    cues: list[Cue] = []
    for start, end, text in placed:
        if cues and start - cues[-1].end_us <= max_gap_us:
            previous = cues.pop()
            cues.append(Cue(previous.start_us, max(previous.end_us, end), f"{previous.text} {text}"))
        else:
            cues.append(Cue(start, end, text))
    return cues


def to_srt(cues: list[Cue]) -> str:
    """The SRT text. Numbered from one, blank line between cues, trailing newline."""
    lines = []
    for index, cue in enumerate(cues, start=1):
        lines.append(str(index))
        lines.append(f"{srt_time(cue.start_us)} --> {srt_time(cue.end_us)}")
        lines.append(cue.text)
        lines.append("")
    return "\n".join(lines)


def safe_name(title: str, fallback: str = "clip") -> str:
    """A title that is safe as a folder name inside a zip AND as an XML text node.

    Two separate problems, handled together because both come from the same untrusted string: a creator's clip title.
    Path traversal (`../`) and reserved characters would let a title write outside its folder when the zip is extracted,
    and a bare `&` or `<` makes the XML unparseable.

    The result is used for the archive's folder name; the XML writer escapes separately with ElementTree.
    """
    cleaned = UNSAFE_IN_NAME.sub("_", title or "").strip().strip(".")
    # A name of only dots, or empty after cleaning, would still be a traversal or a nameless folder.
    cleaned = cleaned.replace("..", "_")
    return (cleaned[:80] or fallback).strip() or fallback


def _timecode(us: int, fps: int) -> str:
    """`00:00:00:00` - frames, not milliseconds. xmeml expects a timecode at the sequence frame rate."""
    frames = int(round(us / US * fps))
    total_seconds, frame = divmod(frames, fps)
    minutes, seconds = divmod(total_seconds, 60)
    hours, minutes = divmod(minutes, 60)
    return f"{hours:02d}:{minutes:02d}:{seconds:02d}:{frame:02d}"


def to_xmeml(*, title: str, width: int, height: int, fps: int, duration_us: int,
             video_name: str, audio_name: str | None) -> str:
    """FCP7 XML (xmeml v4): one sequence, one video clip, optionally one audio clip.

    Scoped on purpose. OpusClip also expresses its caption layout as `<filter>` "Basic Motion" transforms, because their
    captions are editable objects in the NLE. Ours are burned into the picture, so a transform here would move the video
    without moving its captions and produce something that looks broken. The clip arrives finished; the XML is for
    arranging it, not for re-editing it.

    Every `<pathurl>` is **relative** to the archive root, so the package works wherever it is extracted.
    """
    root = ET.Element("xmeml", {"version": "4"})
    sequence = ET.SubElement(root, "sequence", {"id": "sequence-1"})
    ET.SubElement(sequence, "name").text = title
    ET.SubElement(sequence, "duration").text = str(int(round(duration_us / US * fps)))

    rate = ET.SubElement(sequence, "rate")
    ET.SubElement(rate, "timebase").text = str(fps)
    ET.SubElement(rate, "ntsc").text = "FALSE"

    media = ET.SubElement(sequence, "media")
    video = ET.SubElement(media, "video")
    video_format = ET.SubElement(video, "format")
    sample = ET.SubElement(video_format, "samplecharacteristics")
    ET.SubElement(sample, "width").text = str(width)
    ET.SubElement(sample, "height").text = str(height)
    ET.SubElement(sample, "anamorphic").text = "FALSE"
    ET.SubElement(sample, "pixelaspectratio").text = "square"
    ET.SubElement(sample, "fielddominance").text = "none"
    sample_rate = ET.SubElement(sample, "rate")
    ET.SubElement(sample_rate, "timebase").text = str(fps)
    ET.SubElement(sample_rate, "ntsc").text = "FALSE"

    _clip_item(video, "clipitem-video", video_name, "video", fps, duration_us)

    if audio_name:
        audio = ET.SubElement(media, "audio")
        audio_format = ET.SubElement(audio, "format")
        audio_sample = ET.SubElement(audio_format, "samplecharacteristics")
        ET.SubElement(audio_sample, "depth").text = "16"
        ET.SubElement(audio_sample, "samplerate").text = "48000"
        _clip_item(audio, "clipitem-audio", audio_name, "audio", fps, duration_us)

    ET.indent(root, space="  ")
    return '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE xmeml>\n' + ET.tostring(root, encoding="unicode")


def _clip_item(parent: ET.Element, item_id: str, filename: str, media_type: str, fps: int, duration_us: int) -> None:
    item = ET.SubElement(parent, "track")
    clip = ET.SubElement(item, "clipitem", {"id": item_id})
    ET.SubElement(clip, "name").text = filename
    ET.SubElement(clip, "duration").text = str(int(round(duration_us / US * fps)))
    # No `<start>`/`<end>` offsets: the clip fills the sequence from frame zero. Adding them without a source inpoint would
    # make the NLE place it unpredictably.
    rate = ET.SubElement(clip, "rate")
    ET.SubElement(rate, "timebase").text = str(fps)
    ET.SubElement(rate, "ntsc").text = "FALSE"
    ET.SubElement(clip, "in").text = "0"
    ET.SubElement(clip, "out").text = str(int(round(duration_us / US * fps)))
    ET.SubElement(clip, "start").text = "0"
    ET.SubElement(clip, "end").text = str(int(round(duration_us / US * fps)))
    file_element = ET.SubElement(clip, "file", {"id": f"file-{media_type}"})
    ET.SubElement(file_element, "name").text = filename
    # Relative to the archive root. xmeml wants a URL; a bare relative path is what both Premiere and Resolve accept for a
    # package that travels with its media.
    ET.SubElement(file_element, "pathurl").text = filename
    file_rate = ET.SubElement(file_element, "rate")
    ET.SubElement(file_rate, "timebase").text = str(fps)
    ET.SubElement(file_rate, "ntsc").text = "FALSE"
    ET.SubElement(file_element, "duration").text = str(int(round(duration_us / US * fps)))


def extract_audio(source, output) -> bool:
    """The clip's audio as AAC, for the interchange package.

    Returns False when the file has no audio stream, which is not an error: a screen recording without sound is still a
    valid clip, and its package simply has no audio track. Returning False rather than raising is what keeps the XML honest -
    it is written from the same answer, so it never declares a track that is not in the archive.
    """
    import subprocess

    result = subprocess.run(
        ["ffmpeg", "-y", "-v", "error", "-i", str(source), "-vn", "-c:a", "aac", "-b:a", "160k", "-ar", "48000",
         str(output)],
        capture_output=True, text=True, timeout=120, check=False,
    )
    return result.returncode == 0 and output.is_file() and output.stat().st_size > 0


# The frame each profile renders at, as (width, height) for a 9:16 clip.
#
# These are RENDER targets, not post-process scales. A profile that downscaled a 1080p render afterwards would keep the
# caption geometry of the larger frame and produce softer text than rendering at the target size; the renderer already
# lays out for whatever `OUT_W`/`OUT_H` it is given, so the honest way is to render at the profile.
PROFILE_HEIGHTS = {"480p": 480, "720p": 720, "1080p": 1080, "4k": 2160}

# The aspect each ratio renders at, expressed as the frame the renderer should draw into.
RATIOS = {
    "9:16": (9, 16),
    "1:1": (1, 1),
    "16:9": (16, 9),
    "4:5": (4, 5),
}

def frame_for(ratio: str = "9:16", profile: str = "1080p") -> tuple[int, int]:
    """The render frame for a ratio and a resolution profile.

    Both are bounded so a request cannot ask for a 40,000-pixel-wide frame: `frame_for` is the only place that turns a
    caller's string into numbers, so it is the only place that needs to refuse.
    """
    if ratio not in RATIOS:
        raise ValueError(f"Unknown ratio {ratio!r}. Try one of {', '.join(RATIOS)}.")
    if profile not in PROFILE_HEIGHTS:
        raise ValueError(f"Unknown profile {profile!r}. Try one of {', '.join(PROFILE_HEIGHTS)}.")
    across, down = RATIOS[ratio]
    # The profile names the SHORT side, which is what a creator means by it: "1080p" 16:9 is 1920x1080, not 1920 tall.
    short_side = PROFILE_HEIGHTS[profile]
    if across >= down:
        width, height = int(round(short_side * across / down)), short_side
    else:
        width, height = short_side, int(round(short_side * down / across))
    # Even dimensions: yuv420p requires them, and an odd width fails at encode time rather than here.
    width += width % 2
    height += height % 2
    if not (240 <= width <= 7680 and 240 <= height <= 7680):
        raise ValueError("That ratio and profile produce a frame outside the supported range.")
    return width, height
