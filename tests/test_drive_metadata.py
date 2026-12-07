"""Reading a Drive file's duration without downloading it.

A preflight card needs title and duration before a job exists. Downloading a 33 MB file to learn "56 seconds"
would make the card slow and cost bandwidth for every keystroke that settles, so the duration is read out of the
MP4 header - which sits within the first few hundred bytes for the files this was measured against.

Measured on the owner's real file: `moov` began at byte 36, so a 256 KiB range request carries the whole header.
A file whose `moov` sits at the end (uncommon, but legal) cannot be read this way; the caller then falls back to
the declared duration rather than pretending to know.
"""
import struct
import sys
import unittest

sys.path.insert(0, ".")

from saas.workers import drive_source


def mp4_with_moov(timescale: int, duration: int) -> bytes:
    """A minimal MP4 header carrying one mvhd. Not playable - only shaped like the bytes we read."""
    body = b"\x00" * 4 + b"\x00" * 8 + struct.pack(">II", timescale, duration) + b"\x00" * 80
    mvhd = struct.pack(">I", 8 + len(body)) + b"mvhd" + body
    moov = struct.pack(">I", 8 + len(mvhd)) + b"moov" + mvhd
    ftyp = struct.pack(">I", 24) + b"ftyp" + b"isom" + b"\x00\x00\x02\x00" + b"isomiso2avc1mp41"
    return ftyp + moov


class HeaderDurationTests(unittest.TestCase):
    def test_reads_the_duration_out_of_the_header(self):
        head = mp4_with_moov(1000, 55900)      # exactly the owner's file: 55.9 s
        self.assertAlmostEqual(drive_source.duration_from_header(head), 55.9, places=2)

    def test_a_sixty_four_bit_duration_is_handled(self):
        # Version 1 mvhd carries a 64-bit duration. Reading it as a 32-bit number would give a wrong answer
        # rather than an error, which is the worse outcome.
        body = b"\x01" + b"\x00" * 3 + b"\x00" * 16 + struct.pack(">IQ", 1000, 3600 * 1000) + b"\x00" * 80
        mvhd = struct.pack(">I", 8 + len(body)) + b"mvhd" + body
        moov = struct.pack(">I", 8 + len(mvhd)) + b"moov" + mvhd
        self.assertAlmostEqual(drive_source.duration_from_header(moov), 3600.0, places=1)

    def test_a_header_with_no_moov_says_so_rather_than_guessing(self):
        # None means "not readable here", which lets the caller fall back instead of storing a made-up length.
        self.assertIsNone(drive_source.duration_from_header(b"\x00\x00\x00\x18ftypisom" + b"\x00" * 200))

    def test_an_absurd_duration_is_refused(self):
        # A corrupt header should not produce a 400-hour card.
        head = mp4_with_moov(1000, 4_000_000_000)
        self.assertIsNone(drive_source.duration_from_header(head))


if __name__ == "__main__":
    unittest.main(verbosity=2)
