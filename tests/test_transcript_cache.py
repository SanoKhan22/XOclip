"""Reusing the words of a part of a video instead of listening to it again.

The stored words must never be handed to the wrong video, must never cross between people, must survive an
interrupted write, and must never be able to break a job: if an entry is wrong, the words are simply heard again."""
import json
import os
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np

sys.path.insert(0, ".")


def run(directory):
    os.environ.update(XOCLIP_DATA=directory, DATABASE_URL="", XOCLIP_TRANSCRIPT_CACHE="1",
                      XOCLIP_TRANSCRIPT_CACHE_MB="512", XOCLIP_TRANSCRIPT_CACHE_DAYS="30")
    from studio import config, ctx, transcripts, transcribe

    calls = []

    def fake_transcribe(audio, on_progress=None):
        calls.append(len(audio))
        if on_progress:
            on_progress(0.5)
        return [{"w": "hello", "s": 0.0, "e": 0.4}, {"w": "world", "s": 0.5, "e": 0.9}]

    real = transcribe.transcribe
    transcribe.transcribe = fake_transcribe
    try:
        audio = (np.sin(np.arange(16000 * 4) / 40.0) * 8000).astype(np.int16)
        expected = [{"w": "hello", "s": 0.0, "e": 0.4}, {"w": "world", "s": 0.5, "e": 0.9}]

        # A first run hears the words and keeps them.
        with ctx.as_user("owner-one"):
            first = transcripts.words(audio)
        assert first == expected and len(calls) == 1, "the words were heard once"
        assert transcripts.folder("owner-one").is_dir(), "an entry folder was made for this person"

        # The same sound in the same person's work is handed back without being heard again.
        with ctx.as_user("owner-one"):
            again = transcripts.words(audio)
        assert again == first and len(calls) == 1, "a second run reused the stored words"
        print("PASS the same part of a video is not listened to twice")

        # Different sound is different words.
        other = (np.sin(np.arange(16000 * 4) / 90.0) * 8000).astype(np.int16)
        with ctx.as_user("owner-one"):
            transcripts.words(other)
        assert len(calls) == 2, "a different part was heard for itself"
        print("PASS a different part of a video is heard for itself")

        # One person's words are never visible to another, even for the same sound.
        with ctx.as_user("owner-two"):
            transcripts.words(audio)
        assert len(calls) == 3, "another person's identical video was heard, not borrowed"
        assert transcripts.load("owner-two", transcripts.key(audio)) is not None
        assert transcripts.load("owner-three", transcripts.key(audio)) is None
        print("PASS stored words never cross between people")

        # A different speech model cannot inherit entries made by another.
        stamp = transcripts.key(audio, stamp="another-model")
        assert transcripts.load("owner-one", stamp) is None, "another model's entries are not borrowed"
        print("PASS words made by one model are not given to another")

        # A damaged or half-written entry is a miss, not a failure.
        name = transcripts.key(audio)
        path = transcripts.folder("owner-one") / f"{name}.json"
        config.TRANSCRIPT_CACHE_DAYS = 1
        os.utime(path, (0, 0))
        before = len(calls)
        with ctx.as_user("owner-one"):
            recovered = transcripts.words(audio)
        assert recovered == expected and len(calls) == before + 1, "an expired entry is a cache miss on read"
        config.TRANSCRIPT_CACHE_DAYS = 0
        os.utime(path, (0, 0))
        assert transcripts.load("owner-one", name) == expected, "zero days disables expiry"
        config.TRANSCRIPT_CACHE_DAYS = 30
        print("PASS an expired entry is heard again on read when expiry is enabled")

        before = len(calls)
        path.write_text("{not json", encoding="utf-8")
        assert transcripts.load("owner-one", name) is None
        path.write_text(json.dumps({"v": transcripts.FORMAT, "words": [{"w": "x"}]}), encoding="utf-8")
        assert transcripts.load("owner-one", name) is None
        with ctx.as_user("owner-one"):
            transcripts.words(audio)
        assert len(calls) == before + 1, "a damaged entry was heard again"
        print("PASS a damaged entry is heard again instead of breaking the job")

        path.write_text("[]", encoding="utf-8")
        before = len(calls)
        with ctx.as_user("owner-one"):
            recovered = transcripts.words(audio)
        assert recovered == expected and len(calls) == before + 1, "a JSON array is a cache miss"
        print("PASS a JSON array is heard again instead of breaking the job")

        # Turning the cache off goes straight to the model and keeps nothing new.
        config.TRANSCRIPT_CACHE = False
        before = len(calls)
        with ctx.as_user("owner-four"):
            transcripts.words(audio)
        assert len(calls) == before + 1 and not transcripts.folder("owner-four").is_dir()
        config.TRANSCRIPT_CACHE = True
        print("PASS the cache can be turned off")

        # Expiry: an old entry is dropped on the next write.
        config.TRANSCRIPT_CACHE_DAYS = 1
        old = transcripts.folder("owner-one") / "oldone.json"
        old.write_text("{}", encoding="utf-8")
        os.utime(old, (0, 0))
        transcripts.store("owner-one", transcripts.key(audio), first)
        assert not old.exists(), "an entry past its expiry was removed"
        config.TRANSCRIPT_CACHE_DAYS = 30
        print("PASS entries past their expiry are removed")

        # Size: the oldest entries go first once the cache is over its limit.
        config.TRANSCRIPT_CACHE_MB = 1
        config.TRANSCRIPT_CACHE_DAYS = 0
        for i in range(40):
            transcripts.store("owner-five", f"{i:064x}", [{"w": "a" * 5000, "s": 0.0, "e": 1.0}])
        size = sum(p.stat().st_size for p in transcripts.folder("owner-five").iterdir())
        assert size <= 1 * 1024 * 1024, f"the cache stayed under its limit ({size} bytes)"
        config.TRANSCRIPT_CACHE_MB = 512
        config.TRANSCRIPT_CACHE_DAYS = 30
        print("PASS the cache stays under its size limit")

        # Deleting the account throws its stored words away.
        from studio import account
        assert transcripts.folder("owner-one").is_dir()
        transcripts.forget("owner-one")
        assert not transcripts.folder("owner-one").exists()
        assert transcripts.load("owner-one", name) is None
        print("PASS deleting the account deletes the stored words")
    finally:
        transcribe.transcribe = real


if __name__ == "__main__":
    with TemporaryDirectory(prefix="xoclip-transcripts-") as directory:
        run(directory)
