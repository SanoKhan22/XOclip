"""Build the golden media fixtures (Goals.md G3.3.6).

Run this once to create the files under `tests/fixtures/media/`, then commit them. Each fixture is small - a few seconds of
a test pattern and a tone - because the point is to exercise a code path with a *real* container, not to look realistic.

Four fixtures, one per trap that a synthetic single-frame test cannot catch:

* `plain.mp4` - the ordinary case: 640x360, 30 fps, 4 s, with audio.
* `rotated.mp4` - a phone video: stored 360x640 with a 90-degree display matrix, so it *displays* as 640x360. Anything
  reading width/height without the matrix crops from the wrong axis.
* `vfr.mp4` - variable frame rate. A constant-frame-rate reader drifts against the time map, which is what makes captions
  slide off the speech near the end of a long clip.
* `subtitled.mp4` - burned-in text in the lower third, for the caption-band check that avoids stacking our captions on top
  of the source's.

They are generated rather than downloaded so the fixtures are reproducible and carry no licence question. The script is
idempotent: run it again and the same commands produce the same files.

Usage:
    python tests/make_fixtures.py            # write the fixtures
    python tests/make_fixtures.py --check    # report which are missing, write nothing
"""
from __future__ import annotations

import argparse
import shutil
import subprocess
import sys
from pathlib import Path

OUT = Path(__file__).parent / "fixtures" / "media"


def run(*args: str) -> None:
    result = subprocess.run(["ffmpeg", "-y", "-v", "error", *args], capture_output=True, text=True)
    if result.returncode:
        raise SystemExit(f"ffmpeg failed: {result.stderr[-800:]}")


def plain(path: Path) -> None:
    run("-f", "lavfi", "-i", "testsrc2=size=640x360:rate=30:duration=4",
        "-f", "lavfi", "-i", "sine=frequency=440:duration=4",
        "-c:v", "libx264", "-crf", "30", "-preset", "veryfast", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "64k", "-shortest", str(path))


def rotated(path: Path) -> None:
    """Stored portrait, displayed landscape.

    The display matrix is what a phone writes. `ffprobe` reports 360x640 for the stream and `rotation 90` in
    `side_data_list`; a correct reader reports 640x360 as the display size.

    Two passes, because `-display_rotation` is an INPUT option: it rewrites the matrix of a stream being read, so it cannot
    be applied while encoding the output. `-metadata rotate` was the obvious-looking alternative and silently wrote
    nothing, which is exactly the kind of fixture that makes a test pass while proving nothing.
    """
    staged = path.with_suffix(".staged.mp4")
    try:
        run("-f", "lavfi", "-i", "testsrc2=size=360x640:rate=30:duration=3",
            "-f", "lavfi", "-i", "sine=frequency=330:duration=3",
            "-c:v", "libx264", "-crf", "30", "-preset", "veryfast", "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-b:a", "64k", "-shortest", str(staged))
        run("-display_rotation", "90", "-i", str(staged), "-c", "copy", str(path))
    finally:
        staged.unlink(missing_ok=True)


def vfr(path: Path) -> None:
    """Variable frame rate: the frames are not evenly spaced in time.

    Dropping every seventh frame and re-stamping the survivors at 24/s produces real irregular gaps in the packet timeline,
    which is the thing that makes a constant-rate reader drift. `-fps_mode vfr` alone does NOT do it: the nominal rate and
    the packet spacing both stay uniform, so a fixture built that way passes a VFR test while containing no VFR at all.
    """
    run("-f", "lavfi", "-i", "testsrc2=size=320x180:rate=30:duration=4",
        "-f", "lavfi", "-i", "sine=frequency=550:duration=4",
        # `select` alone drops frames and KEEPS their original timestamps, which is what VFR means. Re-stamping them with
        # `setpts=N/24/TB` is the tempting version and is wrong twice over: it packs the survivors into 0.7 s, so the file
        # no longer spans its nominal length and a trim near the end renders nothing at all.
        "-vf", "select='not(mod(n,7))'",
        "-fps_mode", "passthrough",
        "-c:v", "libx264", "-crf", "30", "-preset", "veryfast", "-pix_fmt", "yuv420p",
        # `-t`, not `-shortest`: the retimed video stream is shorter than the audio, so -shortest truncated the whole file
        # to 0.7 s and the fixture stopped containing anything to measure.
        "-c:a", "aac", "-b:a", "64k", "-t", "4", str(path))


def subtitled(path: Path) -> None:
    """Burned-in text in the lower third, where our own captions would land."""
    run("-f", "lavfi", "-i", "testsrc2=size=640x360:rate=30:duration=3",
        "-f", "lavfi", "-i", "sine=frequency=220:duration=3",
        "-vf", "drawbox=x=40:y=270:w=560:h=60:color=black@0.7:t=fill,"
               "drawtext=text='SOURCE CAPTION':fontcolor=white:fontsize=28:x=(w-tw)/2:y=285",
        "-c:v", "libx264", "-crf", "30", "-preset", "veryfast", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "64k", "-shortest", str(path))


BUILDERS = {"plain.mp4": plain, "rotated.mp4": rotated, "vfr.mp4": vfr, "subtitled.mp4": subtitled}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="report missing fixtures and exit")
    args = parser.parse_args()

    if shutil.which("ffmpeg") is None:
        print("ffmpeg is not on PATH. Run this inside the worker image (xoclip:preview).", file=sys.stderr)
        return 1

    missing = [name for name in BUILDERS if not (OUT / name).is_file()]
    if args.check:
        for name in BUILDERS:
            print(f"{name:16} {'present' if (OUT / name).is_file() else 'MISSING'}")
        return 0 if not missing else 1

    OUT.mkdir(parents=True, exist_ok=True)
    for name, build in BUILDERS.items():
        path = OUT / name
        build(path)
        print(f"{name:16} {path.stat().st_size:>9} bytes")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
