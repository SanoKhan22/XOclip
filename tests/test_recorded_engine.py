"""A worker can process a prepared video without the local queue or job store."""
import json
import os
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import numpy as np

sys.path.insert(0, ".")


def run(directory):
    os.environ.update(XOCLIP_DATA=directory, DATABASE_URL="")
    from studio import ctx, recorded

    work = Path(directory) / "job"
    work.mkdir()
    (work / "clips").mkdir()
    source = work / "source.mp4"
    source.touch()
    job = {
        "dir": str(work),
        "source": {"type": "file", "path": str(source), "name": "Recorded test"},
        "options": dict(recorded.DEFAULTS, max_clips=1, captions=False, min_len=8),
        "title": "Recorded test",
        "uploader": "",
        "creator": None,
    }
    words = [{"w": "hello", "s": float(i), "e": i + 0.2} for i in range(12)]
    words.append({"w": "finished.", "s": 15.85, "e": 16.15})
    candidate = {"start": 0, "end": 12, "payoff_end": 11.2, "title": "Clip", "description": "", "hashtags": [], "hook": "", "score": 90}
    stages, ready, messages, selections, prompts = [], [], [], [], []

    def checkpoint(state):
        stages.append(state["stage"])

    def update(state, **changes):
        state.update(changes)
        checkpoint(state)

    def clip_ready(state, clip):
        assert state is job
        ready.append((ctx.uid(), clip["id"], clip["status"]))

    def select_clip(prompt, **kwargs):
        prompts.append(prompt)
        return [candidate], "test", 8

    def render_clip(source_path, output, name, clip, words, width, height):
        assert selections and selections[0]["queued"] == 1
        assert source_path == source and (width, height) == (640, 360)
        assert not words and clip["captions"] is False
        (output / f"{name}.mp4").write_bytes(b"test clip")
        return {"file": f"{name}.mp4"}

    with (ctx.as_user("test-workspace"),
          patch.object(recorded.media, "probe", return_value={"width": 640, "height": 360, "duration": 16}),
          patch.object(recorded.media, "save_thumb", return_value=False),
          patch.object(recorded.media, "extract_audio"),
          patch.object(recorded.media, "load_audio", return_value=np.zeros(260000, dtype=np.float32)),
          patch.object(recorded.transcribe, "model_ready", return_value=True),
          patch.object(recorded.transcribe, "transcribe", return_value=words),
          patch.object(recorded.brain, "ask_ai", side_effect=select_clip),
          patch.object(recorded.render, "render_clip", side_effect=render_clip)):
        recorded.run(job, update=update, checkpoint=checkpoint, log=messages.append, clip_ready=clip_ready,
                     report_selection=lambda **fields: selections.append(fields))

    assert "studio.jobs" not in sys.modules
    assert not (work / "job.json").exists()
    assert stages[-1] == "Done" and "Writing the transcript" in stages
    assert job["status"] == "done" and job["done_blocks"] == 1 and job["progress"] == 1
    assert json.loads((work / "words.json").read_text()) == words
    assert (work / "clips" / "clip01.mp4").is_file()
    assert ready == [("test-workspace", "clip01", "done")]
    assert len(prompts) == 1 and "[15.85] [end=16.00] finished." in prompts[0]
    assert len(selections) == 1
    assert {key: selections[0][key] for key in ("block", "model", "ai_proposed", "accepted", "queued")} == {
        "block": 1, "model": "test", "ai_proposed": 1, "accepted": 1, "queued": 1,
    }
    assert any(message.startswith("Clip ready") for message in messages)
    print("PASS a recorded job writes its results and reports progress without the local job store")


if __name__ == "__main__":
    with TemporaryDirectory(prefix="xoclip-recorded-") as directory:
        run(directory)
