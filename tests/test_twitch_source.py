"""Verify bounded Twitch source preparation without provider calls."""

from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from saas.workers import twitch_source


class TwitchSourceTests(unittest.TestCase):
    def test_selected_section_is_passed_to_downloader(self):
        with TemporaryDirectory() as work, patch.object(twitch_source, "_download") as download, patch.object(
            twitch_source, "probe_mp4", return_value=6,
        ):
            def write_output(command, timeout):
                self.assertEqual(command[-1], "https://www.twitch.tv/videos/12")
                self.assertIn("*6300-6306", command)
                self.assertIn("--force-keyframes-at-cuts", command)
                self.assertEqual(timeout, 20)
                output = Path(command[command.index("-o") + 1].replace("%(ext)s", "mp4"))
                output.write_bytes(b"fixture")
                self.assertEqual(output.parent.parent, Path(work))

            download.side_effect = write_output
            output, seconds = twitch_source.prepare_twitch_source(
                "12", Path(work), expected_seconds=12000, max_seconds=120,
                start_seconds=6300, end_seconds=6306, timeout=20,
            )
            self.assertEqual((output, seconds), (Path(work) / "source.mp4", 6))
            self.assertEqual(list(Path(work).iterdir()), [output])

    def test_invalid_ranges_do_not_download(self):
        with TemporaryDirectory() as work, patch.object(twitch_source, "_download") as download:
            for start, end in [(None, 2), (-1, 2), (2, 2), (0, 121), (299, 301), (True, 5)]:
                with self.subTest(start=start, end=end), self.assertRaises(ValueError):
                    twitch_source.prepare_twitch_source(
                        "12", Path(work), expected_seconds=300, max_seconds=120,
                        start_seconds=start, end_seconds=end,
                    )
            download.assert_not_called()

    def test_whole_source_and_duration_mismatch(self):
        with TemporaryDirectory() as work, patch.object(twitch_source, "_download") as download, patch.object(
            twitch_source, "probe_mp4", side_effect=[2, 6],
        ):
            def write_output(command, timeout):
                self.assertNotIn("--download-sections", command)
                Path(command[command.index("-o") + 1].replace("%(ext)s", "mp4")).write_bytes(b"fixture")

            download.side_effect = write_output
            with self.assertRaises(twitch_source.TwitchSourceUnavailable):
                twitch_source.prepare_twitch_source("12", Path(work), expected_seconds=6, max_seconds=15)
            self.assertEqual(list(Path(work).iterdir()), [])
            output, seconds = twitch_source.prepare_twitch_source("12", Path(work), expected_seconds=6, max_seconds=15)
            self.assertEqual((output, seconds), (Path(work) / "source.mp4", 6))

    def test_failure_removes_partial_output(self):
        with TemporaryDirectory() as work, patch.object(twitch_source, "_download") as download:
            def fail(command, timeout):
                target = Path(command[command.index("-o") + 1])
                target.with_suffix(".part").write_bytes(b"partial")
                raise subprocess.TimeoutExpired(command, timeout)

            download.side_effect = fail
            with self.assertRaises(twitch_source.TwitchSourceUnavailable):
                twitch_source.prepare_twitch_source(
                    "12", Path(work), expected_seconds=300, max_seconds=120,
                    start_seconds=10, end_seconds=16,
                )
            self.assertEqual(list(Path(work).iterdir()), [])


if __name__ == "__main__":
    unittest.main()
