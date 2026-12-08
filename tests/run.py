"""Run the test suite against a throwaway copy of the app.

    python tests/run.py

Starts XOclip on a spare port with an empty, temporary data folder, runs the tests against it, then stops it and
deletes the folder. Your real data and your running server are never touched. No AI key is needed: the tests cover accounts, permissions, limits and the queue, not clip quality."""
import os
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PORT = int(os.environ.get("XOCLIP_TEST_PORT", "8799"))
BASE = f"http://127.0.0.1:{PORT}"


def main() -> int:
    data = Path(tempfile.mkdtemp(prefix="xoclip-test-"))
    env = {**os.environ, "XOCLIP_DATA": str(data), "XOCLIP_PORT": str(PORT), "XOCLIP_PUBLIC_URL": BASE,
           "XOCLIP_HOST": "127.0.0.1", "XOCLIP_AUTO_RELOAD": "0", "DATABASE_URL": "",
           # these tests are about people signing in; tests/test_local.py covers the default
           "XOCLIP_ACCOUNTS": "1", "XOCLIP_FETCH_MODEL": "0", "XOCLIP_UPDATE_CHECK": "0",
           # nothing outside this machine is contacted: no AI, no email, no Google sign-in
           "XOCLIP_SMTP_HOST": "", "XOCLIP_VERIFY_EMAIL": "1",   # the tests cover the confirm-your-email rule
           "GOOGLE_CLIENT_ID": "", "GOOGLE_CLIENT_SECRET": "", "GOOGLE_CLIENT_FILE": "", "PYTHONUNBUFFERED": "1",
           "XOCLIP_AI_KEY": "", "XOCLIP_AI_KEY_FILE": "", "XOCLIP_AI_MODELS": "",
           "XOCLIP_UPLOAD_PART_MB": "5", "XOCLIP_MAX_UPLOAD_MB": "64"}
    log = data / "server.log"
    failed = []
    with log.open("w", encoding="utf-8") as out:
        server = subprocess.Popen([sys.executable, "-m", "studio.server"], cwd=ROOT, env=env, stdout=out, stderr=subprocess.STDOUT)
    try:
        for _ in range(90):
            try:
                urllib.request.urlopen(BASE + "/healthz", timeout=2)
                break
            except Exception:  # noqa: BLE001
                if server.poll() is not None:
                    print(log.read_text(encoding="utf-8", errors="replace")[-2000:])
                    return 1
                time.sleep(1)
        else:
            print("The test server did not start.")
            return 1
        runs = [("branding", ["tests/test_branding.py", BASE]),
                ("permissions", ["tests/test_permissions.py", BASE, str(ROOT), sys.executable]),
                ("abuse and limits", ["tests/test_abuse.py", BASE, str(ROOT)]),
                ("queue under load", ["tests/test_load_queue.py", str(ROOT)]),
                ("deleting and bulk actions", ["tests/test_delete.py"]),
                ("big uploads in pieces", ["tests/test_upload_parts.py", BASE]),
                ("AI services", ["tests/test_ai.py"]),
                ("no sign-in, and the AI key from the dashboard", ["tests/test_local.py"]),
                ("Hindi and Urdu captions in Roman letters", ["tests/test_roman.py"]),
                ("turning captions off and back on", ["tests/test_captions.py"]),
                ("placing captions clear of source subtitles", ["tests/test_source_caption_bands.py"]),
                ("recorded engine entry point", ["tests/test_recorded_engine.py"]),
                ("recorded clip overlap", ["tests/test_clip_overlap.py"]),
                ("recorded clip selection diagnostics", ["tests/test_clip_selection_diagnostics.py"]),
                ("recorded clip payoff", ["tests/test_clip_payoff.py"]),
                ("reusing the words of a video", ["tests/test_transcript_cache.py"]),
                ("connecting YouTube, Instagram, Facebook and TikTok", ["tests/test_connect.py"]),
                ("the new-version notice", ["tests/test_updates.py"]),
                # G2.3-G2.5 and G3.1. These were written as runnable unittest files but never registered here, so the
                # aggregating runner silently skipped them and only a direct invocation exercised them.
                ("the edit document and its time map", ["tests/test_edl_document.py"]),
                ("mapping source time to output time", ["tests/test_edl_timemap.py"]),
                ("the edit API contract", ["tests/test_edit_api_contract.py"]),
                ("probing a source for rotation and frame rate", ["tests/test_media_probe.py"]),
                ("naming and encoding a proxy", ["tests/test_proxy_key.py"]),
                ("building a proxy once and reusing it", ["tests/test_proxy_build.py"]),
                ("granting a proxy URL without leaking the source", ["tests/test_proxy_grant.py"]),
                ("no limits by default", ["tests/test_limits.py"]),
                ("captions never overlap, stuck clips, sentence endings", ["tests/test_stuck.py"]),
                ("ad breaks and frozen screens", ["tests/test_static.py"]),
                ("answers that are not quite right", ["tests/test_answer.py"]),
                ("knowing which game a stream is", ["tests/test_games.py"]),
                ("finding the facecam in a gaming stream", ["tests/test_facecam.py"]),
                ("fresh installs: ffmpeg, the speech model, AI errors", ["tests/test_tools.py"]),
                ("the storage folder: full drive, open, move", ["tests/test_storage.py"]),
                ("security: visitor address, email addresses, Google sign-in, prompts", ["tests/test_hardening.py"]),
                ("favourites and collections", ["tests/test_library.py"]),
                ("long logs, the machine monitor, failed recordings, admin day totals", ["tests/test_robustness.py"])]
        for name, args in runs:
            print(f"\n=== {name} ===", flush=True)
            r = subprocess.run([sys.executable, *args], cwd=ROOT, env=env, capture_output=True, text=True, encoding="utf-8", errors="replace")
            lines = (r.stdout + r.stderr).splitlines()
            passed = sum(1 for x in lines if x.startswith("PASS"))
            for x in lines:
                if not x.startswith("PASS") and x.strip():
                    print("  " + x)
            print(f"  {passed} checks passed")
            if r.returncode != 0 or any(x.startswith("FAIL") for x in lines):
                failed.append(name)
    finally:
        server.terminate()
        try:
            server.wait(timeout=15)
        except subprocess.TimeoutExpired:
            server.kill()
        shutil.rmtree(data, ignore_errors=True)
    print("\nFAILED: " + ", ".join(failed) if failed else "\nAll tests passed.")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
