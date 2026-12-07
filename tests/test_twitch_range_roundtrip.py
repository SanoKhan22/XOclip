"""A range chosen at submit is the range that gets downloaded.

`POST /twitch-vod/jobs` accepted `source_range`, used it only to compute `source_seconds`, and dropped the
offsets - no column held them. Acquisition then downloaded from 0:00 and handed `prepare_twitch_source` a
`expected_seconds` equal to the *window* length, so a 2:00 window of a 15:30 recording failed its duration check
with "The downloaded media does not match the requested duration." Every ranged Twitch import was affected;
a whole-recording import was not, which is why it went unnoticed.

These checks pin the two things that must agree: the offsets are stored, and acquisition passes them through
together with the recording's own length rather than the window's.
"""
import ast
import re
import sys
import unittest
from pathlib import Path

sys.path.insert(0, ".")

ROOT = Path(__file__).resolve().parents[1]


def source(path):
    return (ROOT / path).read_text()


class SubmitStoresTheWindowTests(unittest.TestCase):
    def test_create_acquiring_accepts_and_inserts_the_offsets(self):
        text = source("saas/data/uploads.py")
        self.assertIn("start_seconds", text)
        self.assertIn("source_start_seconds", text)
        self.assertIn("source_end_seconds", text)
        # Both columns must be in the INSERT column list and the value list, or the window is silently dropped.
        body = re.search(r"def create_acquiring\(.*?\n\n\n", text, re.S)
        self.assertIsNotNone(body, "create_acquiring was not found")
        insert = re.search(r"INSERT INTO xoclip\.upload_sessions\s*\((.*?)\)\s*VALUES\s*\((.*?)\)",
                           body.group(0), re.S)
        self.assertIsNotNone(insert, "the INSERT into upload_sessions was not found")
        columns, values = insert.group(1), insert.group(2)
        self.assertIn("source_start_seconds", columns)
        self.assertIn("source_end_seconds", columns)
        slots = [v.strip() for v in values.split(",")]
        self.assertEqual(len(slots), len([c for c in columns.split(",") if c.strip()]),
                         "column and value counts differ, so the INSERT cannot be right")
        self.assertEqual(sum(1 for v in slots if v == "%s"), values.count("%s"))
        # Two offsets and the recording length must each have a slot.
        self.assertGreaterEqual(values.count("%s"), 4)

    def test_submit_passes_the_offsets(self):
        text = source("saas/api/twitch.py")
        self.assertIn("start_seconds=body.source_range.start_seconds", text)
        self.assertIn("end_seconds=body.source_range.end_seconds", text)
        self.assertIn("recording_seconds=body.duration_seconds", text)


class AcquisitionUsesTheWindowTests(unittest.TestCase):
    def test_acquire_reads_the_window_columns(self):
        text = source("saas/workers/acquire.py")
        for column in ("source_start_seconds", "source_end_seconds", "source_recording_seconds"):
            self.assertIn(column, text, f"acquisition never reads {column}")

    def test_acquire_passes_expected_seconds_as_the_recording_length(self):
        # `expected_seconds` is what the range is validated against, so it must be the recording's length, not
        # the window's. Passing the window made every ranged import fail its own bounds check.
        text = source("saas/workers/acquire.py")
        self.assertIn("expected_seconds=recording_seconds", text)
        self.assertIn("start_seconds=window[\"source_start_seconds\"]", text)
        self.assertIn("end_seconds=window[\"source_end_seconds\"]", text)


class RangeShapeTests(unittest.TestCase):
    def test_the_constraint_requires_both_or_neither(self):
        # A half-specified window cannot describe a download, so the database refuses it.
        sql = (ROOT / "saas/data/migrations").glob("*twitch_source_range*")
        text = "".join(p.read_text() for p in sql)
        self.assertIn("(source_start_seconds IS NULL) = (source_end_seconds IS NULL)", text)


if __name__ == "__main__":
    unittest.main(verbosity=2)


class RetryAfterFailureTests(unittest.TestCase):
    """A failed acquisition must be retryable, which the index used to forbid."""

    def test_the_unique_index_covers_only_live_rows(self):
        sql = (ROOT / "saas/data/migrations/0027_acquiring_source_allows_retry.sql").read_text()
        # Scoping to pending/ready is what makes a retry possible; the code's idempotency query agrees.
        self.assertIn("status IN ('pending', 'ready')", sql)
        data = source("saas/data/uploads.py")
        self.assertIn("status IN ('pending', 'ready')", data,
                      "acquiring_active_for and the index must agree on what is one-of-a-kind")
