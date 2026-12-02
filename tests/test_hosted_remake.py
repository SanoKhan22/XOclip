"""Render hosted edits from the original MP4 with FFmpeg."""
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

sys.path.insert(0, ".")
from pydantic import ValidationError

from saas.workers.remake import ClipEdit, render_edit
from studio import media, transcripts


def main():
    for bounds in ({"start": 2, "end": 4.99}, {"start": -0.001, "end": 4},
                   {"start": 0, "end": 180.01}, {"start": 0, "end": "NaN"}):
        try:
            ClipEdit(**bounds)
        except ValidationError:
            pass
        else:
            raise AssertionError(f"Accepted invalid time range: {bounds}")

    with TemporaryDirectory() as root:
        work = Path(root)
        source = work / "source.mp4"
        subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=320x240:rate=15",
                        "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=16000",
                        "-t", "8", "-pix_fmt", "yuv420p", "-c:v", "libx264", "-c:a", "aac", str(source)],
                       check=True)
        source_bytes = source.read_bytes()
        original = {"start": 2, "end": 5, "title": "Original", "score": 82,
                    "reason": "A complete idea", "hashtags": ["demo"]}
        edit = ClipEdit(start="1.25", end="6.25", style="clean", layout="crop", title="Edited",
                        description="New text", hook="Watch this", captions=True)

        def recognize(audio):
            # One second of context on each side of the edit, in source time.
            assert abs(len(audio) - 7 * 16000) <= 1024
            return [{"s": 1.1, "e": 1.5, "w": "Hello"}]

        with patch.object(transcripts, "words", side_effect=recognize):
            edited = render_edit(source, work / "extended", original, edit)
        assert edited["status"] == "done", edited
        assert (edited["start"], edited["end"], edited["layout"], edited["style"]) == (1.25, 6.25, "crop", "clean")
        assert edited["score"] == 82 and edited["hashtags"] == ["demo"] and edited["title"] == "Edited"
        output = work / "extended" / "clips"
        video = media.probe(output / edited["file"])
        assert abs(video["duration"] - 5) < 0.15 and (video["width"], video["height"]) == (1080, 1920)
        cover = (output / edited["cover"]).read_bytes()
        assert cover.startswith(bytes.fromhex("ffd8")) and cover.endswith(bytes.fromhex("ffd9"))
        subtitles = (output / "remake.ass").read_text()
        assert "Hello" in subtitles and "Watch this" in subtitles, subtitles
        assert "0:00:00.10" in subtitles, subtitles

        with patch.object(transcripts, "words", side_effect=AssertionError("Captions are off")):
            trimmed = render_edit(source, work / "trimmed", original, ClipEdit(start=3, end=6, captions=False))
        assert trimmed["status"] == "done"
        assert abs(media.probe(work / "trimmed" / "clips" / trimmed["file"])["duration"] - 3) < 0.15
        try:
            render_edit(source, work / "out-of-bounds", original, ClipEdit(start=5, end=8.01))
        except ValueError as error:
            assert "end of the source" in str(error)
        else:
            raise AssertionError("Accepted a range past the real duration")
        assert source.read_bytes() == source_bytes and original["title"] == "Original"
    print("PASS hosted clip extensions, trim, timed captions, cover and source preservation")


if __name__ == "__main__":
    main()
