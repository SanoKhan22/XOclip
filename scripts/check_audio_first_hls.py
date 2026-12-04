"""Measure the shared media helpers against a local synthetic HLS source."""

from collections import Counter
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from threading import Thread
from time import perf_counter
from unittest.mock import patch


def run(argv):
    return subprocess.check_output(argv, stderr=subprocess.PIPE)


def fixture(root):
    for name, source, codec in (
        ("video", "testsrc2=size=480x270:rate=24", ["-c:v", "libx264", "-g", "48", "-sc_threshold", "0"]),
        ("audio", "sine=frequency=440:sample_rate=48000", ["-c:a", "aac"]),
    ):
        run(["ffmpeg", "-nostdin", "-v", "error", "-f", "lavfi", "-i", source, "-t", "60", *codec,
             "-hls_time", "2", "-hls_playlist_type", "vod", str(root / f"{name}.m3u8")])
    (root / "master.m3u8").write_text(
        '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="sound",NAME="Audio",DEFAULT=YES,URI="audio.m3u8"\n'
        '#EXT-X-STREAM-INF:BANDWIDTH=600000,RESOLUTION=480x270,CODECS="avc1.64001f,mp4a.40.2",AUDIO="sound"\n'
        'video.m3u8\n', encoding="utf-8",
    )


def main():
    from studio import media
    from saas.workers import twitch_source

    received = Counter()

    class Handler(SimpleHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def copyfile(self, source, output):
            while chunk := source.read(16384):
                try:
                    output.write(chunk)
                except (BrokenPipeError, ConnectionResetError):
                    break
                received[self.path] += len(chunk)

    with TemporaryDirectory(prefix="xoclip-hls-") as directory:
        root = Path(directory)
        fixture(root)
        with ThreadingHTTPServer(("127.0.0.1", 0), partial(Handler, directory=root)) as server:
            thread = Thread(target=server.serve_forever, daemon=True)
            thread.start()
            url = f"http://127.0.0.1:{server.server_port}/master.m3u8"

            def measure(name, operation):
                target = root / name
                target.mkdir()
                received.clear()
                start = perf_counter()
                output = operation(target)
                info = json.loads(run(["ffprobe", "-v", "error", "-show_entries",
                                       "format=duration:stream=codec_type", "-of", "json", str(output)]))
                return {"seconds": round(perf_counter() - start, 3), "bytes": sum(received.values()),
                        "video_segments": sum(path.startswith("/video") and path.endswith(".ts") for path in received),
                        "duration": float(info["format"]["duration"]),
                        "streams": [row["codec_type"] for row in info["streams"]]}

            def alignment(source, offset, clip):
                # Compare decoded frames after seeking into an independently downloaded source.
                output = subprocess.run(
                    ["ffmpeg", "-nostdin", "-v", "info", "-ss", str(offset + 0.5), "-i", str(source),
                     "-ss", "0.5", "-i", str(clip), "-lavfi", "ssim", "-frames:v", "1", "-f", "null", "-"],
                    check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True,
                )
                match = next(line.rsplit("All:", 1)[1] for line in output.stderr.splitlines() if " All:" in line)
                return float(match.split()[0])

            def prepare_hosted(target):
                download = twitch_source._download

                def fetch_fixture(command, timeout):
                    assert command[-1] == "https://www.twitch.tv/videos/12"
                    download([*command[:-1], url], timeout)

                with patch.object(twitch_source, "_download", side_effect=fetch_fixture):
                    path, seconds = twitch_source.prepare_twitch_source(
                        "12", target, expected_seconds=60, max_seconds=20,
                        start_seconds=40, end_seconds=46,
                    )
                assert seconds == 6 and list(target.iterdir()) == [path]
                return path

            try:
                full = measure("full", lambda dest: media.download(url, dest))
                audio = measure("audio", lambda dest: media.download_audio(url, dest))
                clip = measure("range", lambda dest: media.download_section(url, dest, "clip", 40, 46, exact=True))
                late = measure("late_range", lambda dest: media.download_section(url, dest, "clip", 53, 59, exact=True))
                hosted = measure("hosted_range", prepare_hosted)
                source = next((root / "full").glob("*.mp4"))
                for offset, result, folder in [(40, clip, "range"), (53, late, "late_range")]:
                    sample = root / folder / "clip.mp4"
                    result["aligned_frame_ssim"] = alignment(source, offset, sample)
                    result["wrong_offset_ssim"] = alignment(source, 0, sample)
                hosted["aligned_frame_ssim"] = alignment(source, 40, root / "hosted_range" / "source.mp4")
                hosted["wrong_offset_ssim"] = alignment(source, 0, root / "hosted_range" / "source.mp4")

            finally:
                server.shutdown()
                thread.join()

    assert audio["streams"] == ["audio"] and audio["video_segments"] == 0
    for result in (clip, late, hosted):
        assert set(result["streams"]) == {"audio", "video"} and abs(result["duration"] - 6) < 0.3
        assert result["video_segments"] < full["video_segments"] and result["bytes"] < full["bytes"]
        assert result["aligned_frame_ssim"] > 0.95
        assert result["aligned_frame_ssim"] > result["wrong_offset_ssim"] + 0.03
    print(json.dumps({"full": full, "audio": audio, "range": clip, "late_range": late, "hosted_range": hosted,
                      "audio_first_bytes": audio["bytes"] + clip["bytes"]}, indent=2))


if __name__ == "__main__":
    main()
