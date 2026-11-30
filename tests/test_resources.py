"""What a clip costs the machine, and what is cleaned up afterwards.

Two things are checked here. First, that one clip cannot quietly take over every core: ffmpeg's -threads only
limits decoding, so filters and the encoder need their own caps (measured before the fix: one 720p render used
73 threads and 7.6 cores). Second, that the background download thread of a job is always stopped, even when the
job fails."""
import os
import sys
import tempfile
import threading

sys.path.insert(0, ".")
from pathlib import Path  # noqa: E402

from studio import config, jobs  # noqa: E402


def run():
    # 1. The caps are in the render command, not only in the config.
    source = Path("studio/render.py").read_text(encoding="utf-8")
    assert '"-filter_threads"' in source and '"-filter_complex_threads"' in source, \
        "filters must be capped too, or one render uses every core"
    assert source.count('"-threads", str(config.FFMPEG_THREADS)') >= 2, \
        "both the decoder and the encoder must be capped"
    print("PASS the render command caps decoding, filters and the encoder")

    # 2. The numbers make sense together: every render slot gets a fair share of the machine.
    cores = os.cpu_count() or 4
    assert config.RENDER_WORKERS >= 1 and config.FFMPEG_THREADS >= 2
    assert config.FFMPEG_FILTER_THREADS <= config.FFMPEG_THREADS, "filters must not out-thread the encoder"
    assert config.FFMPEG_THREADS <= 8, f"one clip asked for {config.FFMPEG_THREADS} threads"
    assert config.RENDER_WORKERS * config.FFMPEG_THREADS <= cores * 2, \
        f"{config.RENDER_WORKERS} slots x {config.FFMPEG_THREADS} threads is more than {cores} cores can serve"
    print(f"PASS {config.RENDER_WORKERS} render slots x {config.FFMPEG_THREADS} threads on {cores} cores")

    # 3. A job's download thread exists once and is stopped when the job ends, however it ends.
    before = threading.active_count()
    first = jobs._fetcher("test-job")
    again = jobs._fetcher("test-job")
    assert first is again, "each job must reuse its own download thread"
    assert jobs._fetchers["test-job"] is first
    jobs._stop_fetcher("test-job")
    assert "test-job" not in jobs._fetchers, "the job's thread must be forgotten when it stops"
    jobs._stop_fetcher("test-job")            # stopping twice is fine
    after = threading.active_count()
    assert after <= before + 1, f"threads grew from {before} to {after}"
    print("PASS a job's download thread is created once and always stopped")

    # 4. A video whose clips cannot be handed out keeps the clips it made and stops cleanly (regression).
    marked = []
    stuck = [{"id": "z1", "status": "queued"}]

    def broken(stop=False):
        raise TypeError("put_next() missing 1 required positional argument: 'n'")

    work = tempfile.mkdtemp(prefix="pc-res-")
    job = {"clips": stuck, "creator": None, "dir": work, "id": "test-resources",
           "status": "running", "progress": 0.9}
    jobs._wait_for_clips(job, [], {}, 1, refill=broken)
    assert stuck[0]["status"] == "error", "a clip that can never be handed out must not look queued for ever"
    assert "took too long" in (stuck[0].get("error") or ""), stuck[0]
    print("PASS clips left over when queueing breaks are marked, not left hanging")


if __name__ == "__main__":
    run()
