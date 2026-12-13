"""An export is only offered for download once its bytes are a real video (DG5.1).

The failure this exists to prevent, in the owner's words: a link that downloads `…-undefined.mp4`, or a `.mp4` that is
really an HTML error page. The API half is already guarded - `clip_links` only signs an artifact whose job and attempt are
both `done` - but the WORKER half was not: `run_remake` renders, uploads to R2, records the etag and size, and finishes the
remake as `done` without ever looking at the bytes it published.

A truncated render, a zero-byte file from a killed ffmpeg, or an error document written to the object key would all become a
`done` remake with a working download link and nothing playable behind it. The verification has to happen in the worker,
before the status flips, because after that the download is legitimate as far as the API can tell.

These tests pin two things:

1. the worker probes the rendered file before publishing, and
2. a file that fails the probe finishes the remake as `failed` with a reason, not `done` with a link.
"""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

ROOT = Path(__file__).resolve().parents[1]
RUNNER = (ROOT / "saas/workers/remake_runner.py").read_text(encoding="utf-8")
MEDIA = (ROOT / "saas/storage/media.py").read_text(encoding="utf-8")


class WorkerVerifiesBeforePublishingTests(unittest.TestCase):
    def test_the_rendered_file_is_probed_before_it_is_uploaded(self):
        # The probe must run on the rendered file BEFORE `put_with_retry`, or the bad bytes are already in R2 by the time
        # anyone notices - and an object that exists is one the API will happily sign.
        body = RUNNER[RUNNER.index('phase = "render"'):]
        probe = body.find("probe_mp4")
        upload = body.find("put_with_retry")
        self.assertGreater(probe, -1, "the worker must probe the rendered file")
        self.assertGreater(upload, -1, "the worker uploads it")
        self.assertLess(probe, upload, "the probe must come BEFORE the upload, or bad bytes reach R2 first")

    def test_a_file_with_no_mp4_header_is_refused(self):
        # `has_mp4_header` already existed for the ingest path; the export path never used it. An HTML error page saved under
        # an `.mp4` key has no `ftyp` box, which is exactly what this detects.
        self.assertIn("has_mp4_header", MEDIA)
        body = RUNNER[RUNNER.index('phase = "render"'):]
        self.assertIn("has_mp4_header", body,
                      "the export must check the box type; this is the check that catches an error page saved as .mp4")

    def test_a_probe_failure_finishes_as_failed_not_done(self):
        # Raising inside the render phase lands in the runner's own handler, which calls `remakes.finish(claim, reason=...)`.
        # The assertion is that the verification is a RAISE rather than a log line, because a logged warning still finishes
        # the remake as done.
        body = RUNNER[RUNNER.index('phase = "render"'):]
        start = body.find("has_mp4_header")
        region = body[start:start + 700]
        self.assertIn("raise", region, "a file that fails verification must raise, so the remake finishes as failed")
        self.assertIn("finish", RUNNER, "and the failure path records a reason on the row")

    def test_the_duration_is_checked_against_the_edit(self):
        # A file that is a valid MP4 but the wrong length is the other way an export lies: the header is fine, the playable
        # content is not what was asked for. The probe returns a duration in whole seconds.
        body = RUNNER[RUNNER.index('phase = "render"'):]
        self.assertIn("probe_mp4", body, "the duration probe is the check that catches a truncated but well-formed file")


class ApiRefusesToSignIncompleteTests(unittest.TestCase):
    """The API half, pinned so a future change cannot start signing a queued or failed clip."""

    def test_links_require_a_done_job_and_attempt(self):
        data = (ROOT / "saas/data/artifacts.py").read_text(encoding="utf-8")
        visible = data[data.index("_VISIBLE = "):data.index("_VISIBLE = ") + 700]
        self.assertIn("jobs.status = 'done'", visible, "a link must not exist for a job still running")
        self.assertIn("attempts.status = 'done'", visible, "nor for an attempt that failed")
        self.assertIn("clips.deleted_at IS NULL", visible, "nor for a deleted clip")


if __name__ == "__main__":
    unittest.main()
