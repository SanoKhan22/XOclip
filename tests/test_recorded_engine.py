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

    def render_clip(source_path, output, name, clip, words, width, height, frame_size=None):
        # `frame_size` is the resolution selector (G4 4.5.01). It is None unless the edit document chose a frame, and this
        # fixture does not, so the assertion below also pins that the DEFAULT path is unchanged.
        assert frame_size is None, f"an unchosen frame must not be passed: {frame_size}"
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


def check_source_window(directory):
    from studio import recorded

    work = Path(directory) / "range-job"
    work.mkdir()
    (work / "clips").mkdir()
    source = work / "source.mp4"
    source.touch()
    job = {
        "dir": str(work),
        "source": {"type": "file", "path": str(source), "name": "Source range"},
        "options": dict(recorded.DEFAULTS, range_start=10, range_end=30, captions=False),
        "title": "Source range",
        "uploader": "",
        "creator": None,
    }
    words = [{"w": f"word{i}.", "s": i, "e": i + 0.2} for i in range(19)]
    audio = np.zeros(40 * 16000, dtype=np.float32)
    audio[:10 * 16000] = 1
    audio[30 * 16000:] = 1
    proposals = [
        {"start": 0, "end": 18.2, "payoff_end": 18.2, "score": 85},
        {"start": 1, "end": 20.2, "payoff_end": 20.2, "score": 99},
    ]
    selections = []

    def transcribe_range(samples, *_args, **_kwargs):
        assert len(samples) == 20 * 16000 and not samples.any()
        return words

    with (patch.object(recorded.media, "probe", return_value={"width": 640, "height": 360, "duration": 40}),
          patch.object(recorded.media, "save_thumb", return_value=False),
          patch.object(recorded.media, "extract_audio"),
          patch.object(recorded.media, "load_audio", return_value=audio),
          patch.object(recorded.transcribe, "model_ready", return_value=True),
          patch.object(recorded.transcribe, "transcribe", side_effect=transcribe_range),
          patch.object(recorded.brain, "ask_ai", return_value=(proposals, "test", 8)),
          patch.object(recorded.render, "render_clip", return_value={"file": "clip01.mp4"}) as renderer):
        recorded.run(job, update=lambda state, **changes: state.update(changes), checkpoint=lambda _: None,
                     log=lambda _: None, clip_ready=lambda *_: None,
                     report_selection=lambda **fields: selections.append(fields))

    assert job["status"] == "done" and len(job["clips"]) == 1
    clip = job["clips"][0]
    assert clip["score"] == 85 and clip["start"] == 10 and 28.2 <= clip["end"] <= 30
    renderer.assert_called_once()
    assert renderer.call_args.args[3]["start"] == 10
    assert selections[0]["rejected"] == {"payoff_after_window": 1}
    saved = json.loads((work / "words.json").read_text())
    assert saved[0]["s"] == 10 and saved[-1]["e"] == 28.2
    print("PASS the source window bounds transcription and preserves original clip and word timestamps")


if __name__ == "__main__":
    with TemporaryDirectory(prefix="xoclip-recorded-") as directory:
        run(directory)
        check_source_window(directory)
