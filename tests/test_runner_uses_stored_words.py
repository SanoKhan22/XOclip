"""The export worker must caption from the STORED transcript, not a fresh transcription.

The owner reported that an exported clip does not carry the caption edits made in the editor. The document refers to
words by the transcript's own ids (`w0`, `w58`): `captions.hidden` is a list of those ids. The worker called the renderer
without `stored_words`, so `render_edit` re-transcribed, which invents NEW ids - every "hidden" word therefore matched
nothing and came back in the file. Re-transcribing also produces different timings, which drifts captions off the voice.

`_stored_words` is the piece that fixes it: given the transcript row the claim now carries, it stages the published JSON
and returns the words. These tests cover the three states it can be in.
"""
import json
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from saas.workers.remake_runner import _stored_words


class FakeStore:
    """Stands in for R2: writes whatever `stage` is asked for, or fails on demand."""

    def __init__(self, payload=None, fail=False):
        self.payload, self.fail = payload, fail
        self.staged = []

    def stage(self, key, etag, size, path, check_active):
        self.staged.append(key)
        if self.fail:
            raise RuntimeError("storage is unavailable")
        Path(path).write_text(json.dumps(self.payload), encoding="utf-8")


class StoredWordsTests(unittest.TestCase):
    def test_the_published_words_are_returned(self):
        words = [{"id": "w0", "w": "alpha", "s": 1.0, "e": 1.5},
                 {"id": "w58", "w": "charlie", "s": 3.0, "e": 3.5}]
        transcript = {"object_key": "workspaces/w/t.json", "object_etag": "e", "size_bytes": 10}
        with TemporaryDirectory() as root:
            got = _stored_words(FakeStore(words), transcript, Path(root))
        self.assertEqual(got, words, "the renderer must receive the transcript's own words and ids")

    def test_no_transcript_means_none_so_the_renderer_falls_back(self):
        # None, not []: `render_edit` treats None as "transcribe it yourself", which is the old behaviour for a clip
        # whose transcript was never published. An empty list would caption nothing at all.
        with TemporaryDirectory() as root:
            self.assertIsNone(_stored_words(FakeStore([]), None, Path(root)))
            self.assertIsNone(_stored_words(FakeStore([]), {}, Path(root)))

    def test_an_unreadable_transcript_falls_back_instead_of_failing_the_export(self):
        # A caption layer is not worth failing an export over. The fallback still produces captions.
        transcript = {"object_key": "k", "object_etag": "e", "size_bytes": 10}
        with TemporaryDirectory() as root:
            self.assertIsNone(_stored_words(FakeStore(fail=True), transcript, Path(root)))

    def test_empty_words_are_treated_as_no_transcript(self):
        # A published-but-empty transcript is not usable input; falling back is better than a captionless export.
        transcript = {"object_key": "k", "object_etag": "e", "size_bytes": 10}
        with TemporaryDirectory() as root:
            self.assertIsNone(_stored_words(FakeStore([]), transcript, Path(root)))


if __name__ == "__main__":
    unittest.main()


class FallbackWordsDirectoryTests(unittest.TestCase):
    """The transcription fallback must create its own output directory.

    A clip whose transcript was never published falls back to transcribing the source. `_source_words` writes
    `words/captions.wav`, and that directory did not exist, so ffmpeg failed with
    "Error opening output ... No such file or directory". The renderer's log was discarded at the time, so the worker
    reported only "RuntimeError" and the cause took a hand reproduction to find.
    """

    def test_the_fallback_creates_the_directory_it_writes_into(self):
        from unittest.mock import patch

        from saas.workers import remake

        calls = {}

        def fake_run(command, timeout=None):
            # The output path is the last argument; assert its parent exists AT THE MOMENT ffmpeg would run.
            out = Path(command[-1])
            calls["parent_exists"] = out.parent.is_dir()
            calls["out"] = out
            out.write_bytes(b"\x00\x00")

        class FakeMedia:
            run = staticmethod(fake_run)

        with TemporaryDirectory() as root:
            work = Path(root) / "words"          # deliberately does NOT exist
            self.assertFalse(work.exists(), "the test must start from a missing directory")
            with patch.object(remake, "importlib", create=True), \
                 patch("studio.media.run", fake_run), \
                 patch("studio.media.load_audio", lambda p: []), \
                 patch("studio.transcripts.words", lambda audio: []):
                remake._source_words(Path("/nonexistent-source.mp4"), work, {"start": 0.0, "end": 4.0})

        self.assertTrue(calls.get("parent_exists"), "ffmpeg was pointed at a directory that does not exist")


class RenderDirectoryGuardTests(unittest.TestCase):
    """The render directory must still be FRESH, and the words scratch must not live inside it.

    `_render_document` creates `work` with `exist_ok=False` on purpose: two renders sharing an output directory would
    overwrite each other's files. The first fix for the missing `words/` directory created `work/words` BEFORE that
    guard, so the export failed with `FileExistsError: ... /edit` instead. The transcription scratch is therefore a
    sibling of `work`, not a child.
    """

    def test_the_words_scratch_is_not_inside_the_render_directory(self):
        import inspect

        from saas.workers import remake

        source = inspect.getsource(remake._render_document)
        self.assertIn('work.parent / (work.name + "-words")', source,
                      "the words scratch must be a sibling of `work`, or the exist_ok=False guard raises")
        self.assertNotIn('_source_words(source, work / "words"', source,
                         "writing under `work` creates it before the freshness guard runs")

    def test_the_guard_is_still_strict(self):
        # If someone relaxes this to exist_ok=True, two renders could share a directory and overwrite each other.
        import inspect

        from saas.workers import remake

        source = inspect.getsource(remake._render_document)
        self.assertIn("work.mkdir(parents=True, exist_ok=False)", source)
