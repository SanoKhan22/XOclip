"""What happens when the AI service cannot be reached for a moment.

A real failure looked like this: one "Caption wording fix" call died in 87 ms with `[Errno 113] No route to host`,
and because that single blip was treated as a closed door, the AI was switched off for two minutes and a video was
picked by loudness instead. These checks keep a blink a blink."""
import os
import sys
import tempfile
from unittest.mock import patch

os.environ["XOCLIP_DATA"] = tempfile.mkdtemp(prefix="pc-retry-")
os.environ["DATABASE_URL"] = ""
os.environ.update(XOCLIP_AI_PROVIDER="gemini", XOCLIP_AI_MODELS="model-a", XOCLIP_AI_KEY="test-key-123456")
sys.path.insert(0, ".")
from studio import ai, brain, config, db, usage  # noqa: E402

db.init()
fails = []


def check(name, ok, extra=""):
    print(("PASS " if ok else "FAIL ") + name + (f"  {extra}" if extra and not ok else ""))
    ok or fails.append(name)


def ask(calls):
    """Runs one ask_ai with the network replaced by `calls` (exceptions or (answer, model, tokens))."""
    brain._down_until, brain._down_run = 0.0, 0
    made = []

    def fake_call(model, prompt, schema=None, timeout=None, budget=None):
        item = calls[min(len(made), len(calls) - 1)]
        made.append(item)
        if isinstance(item, Exception):
            raise item
        return item

    with patch.object(ai, "call", side_effect=fake_call), patch.object(ai, "models", return_value=["model-a"]), \
         patch.object(config, "ai_ready", return_value=True), patch.object(usage, "record"), \
         patch.object(ai, "clear_problem"), patch.object(ai, "note_problem"), \
         patch.object(brain.time, "sleep"), patch.object(brain.trace, "event"):
        try:
            out = brain.ask_ai("question", purpose="reviewing moments")
            return out, made, None
        except Exception as e:  # noqa: BLE001
            return None, made, e


def run():
    # 1. One blip is retried at once, and the answer still arrives.
    out, made, err = ask([OSError(113, "No route to host"), ({"moments": []}, 30, 12)])
    check("a single 'no route to host' is retried and the answer arrives", out is not None and err is None, str(err))
    check("it was tried twice", len(made) == 2, len(made))
    check("no blackout after a blip that worked", brain._down_until == 0.0 and brain._down_run == 0, brain._down_until)

    # 2. Two blips in a row: the service is left alone for a short while, not two minutes.
    out, made, err = ask([OSError(113, "No route to host")])
    wait = brain._down_until - brain.time.time()
    check("two failures in a row raise a readable error", err is not None and "No route to host" in str(err), str(err))
    check("the pause after a bad route is short (about 20s)", 0 < wait <= 25, round(wait, 1))

    # 3. A name that does not resolve is a setting to fix: the pause there is long.
    out, made, err = ask([OSError(-2, "Name or service not known")])
    wait = brain._down_until - brain.time.time()
    check("an unresolvable name pauses longer (about 120s)", 60 < wait <= 125, round(wait, 1))

    # 4. During the pause nothing is asked at all: no timeouts pile up per question.
    made_after = []
    with patch.object(ai, "call", side_effect=lambda *a, **k: made_after.append(1)):
        try:
            brain.ask_ai("question", purpose="reviewing moments")
            raised = False
        except brain.ProviderUnavailable:
            raised = True
    check("while paused, no request is made", raised and not made_after, made_after)

    if fails:
        raise SystemExit(f"{len(fails)} check(s) failed")
    print("ALL PASSED")


if __name__ == "__main__":
    run()
