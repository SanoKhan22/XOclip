"""The frame a clip is encoded at, and how many of one video's clips wait for a render slot at once.

A 720p video used to be encoded at 1080x1920: twice the pixels for no extra detail, which is the single biggest
reason a set of clips took minutes. These tests keep the cheaper frame honest, and keep one long video from
filling every render slot while other videos wait behind it."""
import json
import subprocess
import sys
import tempfile
import time
from concurrent.futures import Future
from pathlib import Path

sys.path.insert(0, ".")
from studio import render  # noqa: E402


def _probe(path):
    out = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                          "stream=width,height,r_frame_rate", "-of", "csv=p=0", str(path)],
                         capture_output=True, text=True).stdout.strip()
    w, h, rate = out.split(",")
    return int(w), int(h), rate


def run():
    # 1. The frame follows the quality chosen when the video was added, and never goes above 1080x1920.
    assert render.out_size(720) == (720, 1280), render.out_size(720)
    assert render.out_size(1080) == (1080, 1920)
    assert render.out_size(360) == (360, 640)
    assert render.out_size(None) == (1080, 1920)
    assert render.out_size("nonsense") == (1080, 1920)
    assert render.out_size("720") == (720, 1280)
    print("PASS a 720p video is encoded at 720x1280, not blown up to 1080x1920")

    # 2. Every layout is built for the frame it is given, and never makes frames the source does not have.
    blur = render._filter("blur", 1080, out=(720, 1280), rate=24)
    assert "scale=720:1280" in blur and "fps=24" in blur, blur
    assert "scale=720:1280" in blur and "crop=180:320" in blur, f"blurred fill is not scaled: {blur}"
    crop = render._filter("crop", 1080, out=(720, 1280), rate=24)
    assert "crop=720:1280" in crop, crop
    smart = render._filter("smart", 1080, crop_plan={"crop_w": 405, "crop_h": 720, "x0": 100, "lines": []},
                           out=(720, 1280), rate=24)
    assert "crop@c=w=405:h=720" in smart and "scale=720:1280" in smart, smart
    gameplay = render._filter("gameplay", 1080, facecam=[1200, 40, 320, 180], out=(720, 1280), rate=24)
    assert "overlay=" in gameplay and "1280" in gameplay, gameplay
    assert "1920" not in gameplay.replace("1920x", ""), f"gameplay still sized for the tall frame: {gameplay}"
    print("PASS blur, crop, smart and gameplay layouts all encode at the chosen frame")

    # 3. A real clip: 640x360 source at 24 fps -> 720x1280 file with captions scaled onto it, at 24 fps.
    work = Path(tempfile.mkdtemp(prefix="xoclip-size-"))
    src = work / "small.mp4"
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=640x360:rate=24",
                    "-f", "lavfi", "-i", "sine=frequency=440", "-t", "4", "-pix_fmt", "yuv420p",
                    "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", str(src)], check=True)
    words = [{"w": "hello", "s": 0.2, "e": 0.9}, {"w": "world", "s": 1.0, "e": 1.8}]
    clip = {"start": 0.0, "end": 3.0, "layout": "crop", "style": "bounce", "hook": "TESTING THE FRAME",
            "captions": True, "highlight_words": []}
    made = render.render_clip(src, work / "out", "clip01", clip, words, 640, 360, quality=720, src_fps=24)
    w, h, rate = _probe(work / "out" / made["file"])
    assert (w, h) == (720, 1280), f"expected 720x1280, got {w}x{h}"
    assert rate.startswith("24"), f"expected 24 fps, got {rate}"
    ass = (work / "out" / "clip01.ass").read_text(encoding="utf-8")
    assert "PlayResX: 1080" in ass and "PlayResY: 1920" in ass, "captions must be authored for 1080x1920 and scaled"
    print(f"PASS a real clip encodes at {w}x{h} @ {rate} with captions authored for 1080x1920")

    # 4. One video's clips go into the render queue two at a time, so a ten-clip video cannot hold up the others.
    from studio import jobs
    assert jobs.RENDER_WINDOW == 2, f"expected a window of 2, got {jobs.RENDER_WINDOW}"
    todo = [f"clip{i}" for i in range(6)]
    batches, peak = [], 0
    while todo:
        out, left = jobs.window(todo, jobs.RENDER_WINDOW, lambda c: c)
        assert left == bool(todo), "window() must say whether clips are left"
        batches.append(out)
        peak = max(peak, len(out))
    assert peak == 2, f"more than 2 clips of one video were handed over at once: {peak}"
    assert [len(b) for b in batches] == [2, 2, 2], f"expected batches of 2, got {batches}"
    drained = jobs.window([("clip9", object())], 0, lambda c: c, drain=True)
    assert len(drained) == 1 and not todo, "draining must give back whatever was never submitted"
    print(f"PASS a six-clip video is handed over in batches of {[len(b) for b in batches]}, never more than 2 at once")

    # 5. _wait_for_clips keeps asking for the next clips while it waits, and stops when the video is out of clips.
    fresh = [{"id": f"d{i}", "status": "queued"} for i in range(4)]
    queue = list(fresh)
    seen = []

    def refill(stop=False):
        if stop:
            return [(None, c) for c in queue], False
        out = []
        while queue and len(out) < 2:
            c = queue.pop(0)
            f = Future()
            f.set_result(c["id"])
            out.append((f, c))
        return out, bool(queue)

    jobs._wait_for_clips({"clips": fresh, "creator": None, "dir": str(work)}, [], {}, 1, refill=refill)
    assert not queue, "every clip of the video must be handed over before the wait ends"
    print("PASS waiting for clips keeps drawing the next ones from the video's own list")

    # 6. The exact call that failed in production: a video with clips left over must survive a queue helper that is
    #    asked for the next clips with no argument (the reported bug), and a broken helper must never kill the video.
    left_over = [("c1", "words"), ("c2", "words")]
    drained = jobs.window(left_over, 0, lambda c: c, drain=True)
    assert [c for _f, c in drained] == ["c1", "c2"], f"draining must return the clips, not their words: {drained}"
    assert not left_over, "draining must empty the pending list"

    broken_calls = []

    def broken(stop=False):
        broken_calls.append(stop)
        raise TypeError("put_next() missing 1 required positional argument: 'n'")

    stuck = [{"id": "s1", "status": "queued"}, {"id": "s2", "status": "queued"}]
    job = {"clips": stuck, "creator": None, "dir": str(work)}
    jobs._wait_for_clips(job, [], {}, 1, refill=broken)      # must not raise: the video keeps what it made
    print("PASS a broken clip hand-out stops quietly instead of failing the whole video")


if __name__ == "__main__":
    run()
