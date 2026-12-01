"""Generate repeatable videos and verify source caption detection and export positions."""
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path
from unittest.mock import patch

import numpy as np
from PIL import Image, ImageDraw, ImageFont

sys.path.insert(0, ".")
FONT = Path("studio/fonts/Poppins-ExtraBold.ttf").resolve()
PHRASES = ["THE FIRST CUT", "WATCH THIS PART", "HERE WE GO", "WHAT A FINISH", "ONE MORE TIME"]


def fixture(path, kind):
    font = ImageFont.truetype(str(FONT), 34)
    with subprocess.Popen(
        ["ffmpeg", "-v", "error", "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "640x360",
         "-framerate", "5", "-i", "-", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000",
         "-shortest", "-c:v", "libx264", "-threads", "2", "-pix_fmt", "yuv420p", str(path)],
        stdin=subprocess.PIPE,
    ) as proc:
        for i in range(25):
            image = Image.new("RGB", (640, 360), (40, 100, 145))
            draw = ImageDraw.Draw(image)
            x = i * 19 % 550
            draw.rectangle((x, 14, x + 85, 145), fill=(200, 80, 40))
            draw.polygon(((0, 330), (105, 220), (172, 330)), fill=(102, 156, 80))
            if kind == "captioned" or (kind == "uncertain" and i < 5):
                draw.text((320, 259), PHRASES[i // 5], font=font, anchor="mm", fill="white", stroke_width=3,
                          stroke_fill="black")
            elif kind == "lower-third":
                draw.rectangle((55, 233, 585, 284), fill=(16, 29, 49))
                draw.text((320, 259), "ALEX MORGAN", font=font, anchor="mm", fill="white", stroke_width=3,
                          stroke_fill="black")
            elif kind == "gameplay":
                draw.text((100, 279), f"HP {100 - i}", font=font, anchor="mm", fill="white", stroke_width=3,
                          stroke_fill="black")
                draw.text((538, 266), str(i), font=font, anchor="mm", fill="white", stroke_width=3,
                          stroke_fill="black")
            proc.stdin.write(image.tobytes())
        proc.stdin.close()
        assert proc.wait(timeout=20) == 0


def caption_center(ass):
    for line in ass.splitlines():
        if line.startswith("Dialogue:") and ",Cap," in line:
            return int(re.search(r"\\pos\(\d+,(\d+)\)", line)[1])
    return None


def check_rendered_gap(path, width, height, center):
    raw = subprocess.run(
        ["ffmpeg", "-v", "error", "-ss", "0.65", "-i", str(path), "-frames:v", "1",
         "-pix_fmt", "rgb24", "-threads", "1", "-f", "rawvideo", "-"],
        capture_output=True, check=True, timeout=20,
    ).stdout
    r, g, b = np.frombuffer(raw, dtype=np.uint8).reshape(height, width, 3).transpose(2, 0, 1)
    generated = np.where((r > 225) & (g < 125) & (b < 140))[0]
    source = np.where((r > 230) & (g > 230) & (b > 230))[0]
    assert len(generated) > 100 and len(source) > 100
    assert abs(np.median(generated) - center) < 70
    assert min(source) - max(generated) >= 12 or min(generated) - max(source) >= 12


def main(directory):
    os.environ["XOCLIP_DATA"] = str(directory / "data")
    from studio import quality, render

    paths = {kind: directory / f"{kind}.mp4" for kind in ("captioned", "clean", "gameplay", "lower-third", "uncertain")}
    for kind, path in paths.items():
        fixture(path, kind)
    band = quality.source_caption_band(paths["captioned"], 0, 5)
    assert band and 0.65 < band[0] < 0.73 < band[1] < 0.80, band
    print("PASS changing source captions produce a narrow band in source coordinates")

    with patch.object(quality.subprocess, "run", wraps=quality.subprocess.run) as sample:
        for kind in ("clean", "gameplay", "lower-third", "uncertain"):
            before = sample.call_count
            assert quality.source_caption_band(paths[kind], 0, 5) is None, kind
            assert sample.call_count - before <= 5, kind
        assert quality.source_caption_band(directory / "missing.mp4", 0, 5) is None
    print("PASS clean footage, gameplay HUDs, lower-thirds, sparse text and unreadable files keep default placement")

    # The source line overlaps the default in crop, including gameplay overlay. Blur already leaves room below it.
    words = [{"s": 0.5, "e": 1.1, "w": "generated"}]
    config = {"start": 0, "end": 1.4, "hook": "", "style": "hype"}
    for layout, settings, moves in (
        ("crop", {}, True),
        ("blur", {}, False),
        ("gameplay", {"facecam": [10, 10, 160, 90]}, True),
        ("gameplay", {"facecam": [10, 10, 160, 90], "facecam_mode": "split"}, True),
    ):
        clip = dict(config, layout=layout, **settings)
        with patch.object(render, "_render_in", return_value={}) as encode:
            render.render_clip(paths["captioned"], directory, "default", clip, words, 640, 360)
            default = caption_center(encode.call_args.args[-1])
        name = f"result-{layout}-{'split' if clip.get('facecam_mode') else 'normal'}"
        result = render.render_clip(paths["captioned"], directory, name,
                                    dict(clip, source_caption_band=band), words, 640, 360)
        center = caption_center((directory / f"{name}.ass").read_text())
        assert (center != default) == moves, (name, center, default)
        check_rendered_gap(directory / result["file"], render.W, render.H, center)
        subprocess.run(["ffmpeg", "-v", "error", "-xerror", "-i", str(directory / result["file"]),
                        "-f", "null", "-"], check=True, timeout=20)
        print(f"PASS {name} exports and decodes with caption center {center} (default {default})")

    with patch.object(render, "_render_in", return_value={}) as encode:
        render.render_clip(paths["captioned"], directory, "off",
                           dict(config, captions=False, source_caption_band=band), words, 640, 360)
        assert caption_center(encode.call_args.args[-1]) is None
    print("PASS a detected source band does not enable captions")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="xoclip-source-captions-") as directory:
        main(Path(directory))
