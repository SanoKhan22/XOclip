"""Exercise delayed live review and captions without a stream or a model."""
import os
from pathlib import Path
import sys
import tempfile
from unittest.mock import patch

sys.path.insert(0, ".")


class ImmediateThread:
    def __init__(self, target, **kwargs):
        self.target = target

    def start(self):
        self.target()


def main(folder):
    os.environ["XOCLIP_DATA"] = folder
    from studio import brain, jobs, live
    from studio.live import clip_audio, review

    job = {"dir": folder, "title": "Game", "creator": "game", "clips": [], "ai": {}}
    session = live.Session(job, {"buffer_min": 20, "min_len": 10, "max_len": 60})
    session.segments = [(Path(folder) / "piece.ts", 0, 900)]
    proposal = {"start": 50, "end": 70}
    job["clips"] = [proposal]
    with (patch.object(live.config, "LIVE_REVIEW", True),
          patch.object(live.config, "ai_ready", return_value=True),
          patch.object(live.load, "busy", return_value=False),
          patch.object(live.jobs, "save"),
          patch.object(review.usage, "set_context"),
          patch.object(live.ctx, "bind", side_effect=lambda fn: fn),
          patch.object(review.threading, "Thread", ImmediateThread),
          patch.object(brain, "review_live", return_value=[proposal]) as review_model):
        session.t_done = 899
        review.review_recent(session)
        review_model.assert_not_called()
        session.t_done = 900
        review.review_recent(session)
        review_model.assert_called_once()
        assert job["review"]["through"] == 300
        assert job["review"]["candidates"] == []
        assert not session.reviewing
        session.segments = [(Path(folder) / "piece.ts", 620, 1600)]
        session.t_done = 1600
        review.review_recent(session)
        assert job["review"]["through"] == 900
        assert job["review"]["expired"] == 2
        assert review_model.call_count == 1
    print("PASS delayed review waits, excludes existing clips and skips expired footage")

    session.ai_busy = 1
    assert session._ask_ai() is False
    print("PASS a busy judge reports that it did not accept the trigger")

    session.words = [{"w": w, "s": 110 + i, "e": 110.5 + i}
                     for i, w in enumerate(("one", "two", "three", "four", "five"))]
    heard = [dict(w, s=w["s"] - 100, e=w["e"] - 100) for w in session.words]
    with (patch.object(live.media, "extract_audio"), patch.object(live.media, "load_audio"),
          patch.object(clip_audio.transcribe, "transcribe", return_value=heard)):
        offset, words = clip_audio.align(session, Path(folder) / "clip.ts", 102, 20)
    assert offset == 100 and words == heard
    clip = {"start": 109, "end": 116, "source_words": heard}
    with patch.object(brain, "english_captions", side_effect=lambda words, *a, **kw: words):
        assert jobs._caption_words(job, clip, [], offset) == heard
    print("PASS matching speech supplies saved media timestamps to captions")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as folder:
        main(folder)
