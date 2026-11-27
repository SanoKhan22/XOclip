"""Unit tests for smart reframing trajectory math and per-clip static filtering."""
import sys
from unittest.mock import patch

sys.path.insert(0, ".")
from studio import quality, reframe  # noqa: E402


def run():
    # 1. Trajectory stays bounded, ignores small deadband jitter, and resets cleanly on scene cuts.
    centers = [0.20, 0.21, 0.20, 0.85, 0.85]
    cuts = [True, False, False, True, False]
    cw, ch, x0, lines = reframe.build_trajectory(centers, cuts, 1920, 1080, 1080, 1920)
    assert cw == 608 and ch == 1080
    assert 0 <= x0 <= 1920 - cw
    assert any("crop@c x " in l for l in lines), f"expected scene-cut pan sendcmd, got {lines}"
    # Deadband keeps frames 1-2 locked to frame 0; cut at index 3 (t=1.5s) jumps immediately.
    assert lines[0].startswith("1.500 crop@c x "), f"expected jump at 1.500s cut, got {lines}"
    print("PASS trajectory bounds, deadband stability, and scene-cut snap")

    # 2. filter_static_clips drops ad slates when moving clips exist, but preserves static-cover podcasts.
    clips = [{"start": 0.0, "end": 20.0}, {"start": 30.0, "end": 50.0}]
    with patch("studio.quality.Path.is_file", return_value=True):
        with patch.object(quality, "is_static_clip", side_effect=[True, False]):
            kept, dropped = quality.filter_static_clips(clips, "fake.mp4")
            assert len(kept) == 1 and len(dropped) == 1 and kept[0]["start"] == 30.0
        with patch.object(quality, "is_static_clip", side_effect=[True, True]):
            kept, dropped = quality.filter_static_clips(clips, "fake.mp4")
            assert len(kept) == 2 and len(dropped) == 0
    print("PASS per-clip static filter drops slates without breaking static-cover podcasts")


if __name__ == "__main__":
    run()
