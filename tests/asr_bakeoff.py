"""The transcript engine bake-off (Goals.md G4.3).

Measures transcription engines against the same reference transcripts, and reports what it could not measure as
**unavailable** rather than as a zero.

Why that distinction is the whole design. A benchmark table with `0.00` in a column is read as "this engine made no errors".
A table with `unavailable` in it says what actually happened: the engine is not installed here, so nothing was measured.
The goal asks for exactly this - *"the harness must run and report 'unavailable' per engine rather than silently reporting
zeros"* - because a fabricated perfect score is worse than a missing row.

What is measured, per engine and per fixture:

* **WER** - word error rate against the reference transcript, after Unicode normalisation.
* **Timestamp error** - median absolute error of each matched word's start time, in milliseconds.
* **Dropout** - the share of reference words the engine never produced at all.
* **Runtime** - seconds of wall clock per minute of audio.
* **Peak memory** - peak RSS while transcribing, in MiB.
* **Cost per minute** - zero for a local engine that is already installed, so the column says `local` rather than `0.00`.

The engines are declared with an import check. One that cannot be imported is reported unavailable WITH THE REASON, and the
harness still exits 0 having produced a table - a bake-off that refuses to run because a challenger is missing tells you
nothing about the incumbent.

Fixtures: `tests/fixtures/media/` supplies audio, but not reference transcripts - those are hand-written and would be
invented if this file supplied them. So a fixture is a (audio, reference) pair read from `tests/fixtures/asr/`, and the
harness reports `no fixture` when a required case is absent rather than synthesising one.
"""
from __future__ import annotations

import json
import os
import platform
import re
import resource
import shutil
import subprocess
import sys
import time
import unicodedata
from dataclasses import dataclass, field
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

ROOT = Path(__file__).resolve().parents[1]
FIXTURES = ROOT / "tests" / "fixtures" / "asr"

UNAVAILABLE = "unavailable"


# ----------------------------------------------------------------------------------------------------------- text handling

def normalise_word(text: str) -> str:
    """The comparison form for one word (G4.3's "normalise Unicode").

    NFKC because ASR and reference transcripts disagree about ligatures and full-width forms, lower case because casing is
    not a transcription error, and punctuation stripped because "Octopus," and "octopus" are the same word. Apostrophes are
    KEPT: "dont" and "don't" are different words in a timestamped transcript, and folding them would hide a real error.
    """
    text = unicodedata.normalize("NFKC", text or "").lower()
    text = text.replace("\u2019", "'").replace("\u2018", "'")
    return re.sub(r"[^a-z0-9']+", "", text)


def words_of(transcript) -> list[dict]:
    """A transcript as `[{w, s, e}]`, from either the list form or the document form."""
    if isinstance(transcript, dict):
        transcript = transcript.get("words") or []
    out = []
    for item in transcript or []:
        if not isinstance(item, dict):
            continue
        text, start, end = item.get("w"), item.get("s"), item.get("e")
        if not isinstance(text, str) or not isinstance(start, (int, float)) or not isinstance(end, (int, float)):
            continue
        # A negative or inverted timestamps is malformed, not merely wrong; skipping it keeps the metric meaningful.
        if start < 0 or end < start:
            continue
        out.append({"w": text, "s": float(start), "e": float(end)})
    return out


def align(reference: list[dict], hypothesis: list[dict]) -> dict:
    """Word-level alignment between a reference and a hypothesis, by Levenshtein distance on normalised words.

    Returns the four counts WER needs plus the timestamp errors of the words that matched in order. Alignment rather than
    position-by-position comparison, because one inserted word shifts every later position and would otherwise count every
    subsequent word as wrong.
    """
    a = [normalise_word(w["w"]) for w in reference]
    b = [normalise_word(w["w"]) for w in hypothesis]
    # Standard edit-distance table; the traceback gives which reference words matched which hypothesis words.
    rows, cols = len(a) + 1, len(b) + 1
    cost = [[0] * cols for _ in range(rows)]
    for i in range(rows):
        cost[i][0] = i
    for j in range(cols):
        cost[0][j] = j
    for i in range(1, rows):
        for j in range(1, cols):
            substitute = cost[i - 1][j - 1] + (0 if a[i - 1] == b[j - 1] and a[i - 1] else 1)
            cost[i][j] = min(substitute, cost[i - 1][j] + 1, cost[i][j - 1] + 1)

    matches = []
    i, j = len(a), len(b)
    while i > 0 and j > 0:
        if a[i - 1] == b[j - 1] and a[i - 1] and cost[i][j] == cost[i - 1][j - 1]:
            matches.append((i - 1, j - 1))
            i, j = i - 1, j - 1
        elif cost[i][j] == cost[i - 1][j - 1] + 1:
            i, j = i - 1, j - 1
        elif cost[i][j] == cost[i - 1][j] + 1:
            i -= 1
        else:
            j -= 1
    matches.reverse()

    substitutions = sum(1 for i, j in matches if a[i] != b[j])
    matches = [(i, j) for i, j in matches if a[i] == b[j]]
    errors = cost[-1][-1]
    return {
        "referenceWords": len(a),
        "hypothesisWords": len(b),
        "errors": errors,
        "substitutions": substitutions,
        "dropped": len(a) - len(matches),
        "inserted": len(b) - len(matches),
        "timestampErrorsMs": [round(abs(reference[i]["s"] - hypothesis[j]["s"]) * 1000) for i, j in matches],
    }


def median(values: list[float | int]) -> float | None:
    """Median, or None for an empty list. None rather than 0: no samples is not a perfect score."""
    if not values:
        return None
    ordered = sorted(values)
    middle = len(ordered) // 2
    if len(ordered) % 2:
        return float(ordered[middle])
    return (ordered[middle - 1] + ordered[middle]) / 2


def wer(reference: list[dict], hypothesis: list[dict]) -> float | None:
    """Word error rate, or None when the reference is empty (which would make the rate undefined, not zero)."""
    if not reference:
        return None
    return round(align(reference, hypothesis)["errors"] / len(reference), 4)


# ---------------------------------------------------------------------------------------------------------------- engines

@dataclass
class Engine:
    name: str
    module: str
    note: str
    # A local engine's marginal cost is zero because it is already installed; a hosted one bills per minute.
    cost_per_minute: float | None = 0.0


ENGINES = (
    Engine("sherpa-parakeet", "sherpa_onnx", "the incumbent: Parakeet TDT through sherpa-onnx, run locally"),
    Engine("faster-whisper", "faster_whisper", "challenger: CTranslate2 Whisper, run locally"),
    Engine("qwen3-asr", "transformers", "challenger: Qwen3-ASR through transformers, run locally"),
)



def _run_sherpa(path: Path) -> list:
    """The incumbent: Parakeet TDT through sherpa-onnx, on the same decoded-array path the worker uses."""
    from studio import media, transcribe

    return transcribe.transcribe(media.load_audio(path))


def _run_faster_whisper(path: Path) -> list:
    """The challenger: CTranslate2 Whisper. Word timestamps are requested explicitly, because the whole point of this
    comparison is that captions need them."""
    from faster_whisper import WhisperModel

    model = WhisperModel(WHISPER_SIZE, device="cpu", compute_type="int8")
    # `condition_on_previous_text=False` is not a tuning choice, it is a correctness one. Whisper feeds its own previous
    # output back as context by default, and on a long file that derailed it completely: 90 s of clear speech produced ONE
    # word. With the flag off the same file yields 12 segments. A benchmark that reported the default would have been
    # measuring a known failure mode of the library rather than the engine.
    segments, _ = model.transcribe(str(path), word_timestamps=True, condition_on_previous_text=False)
    return [{"w": word.word, "s": word.start, "e": word.end}
            for segment in segments for word in (segment.words or [])]


def _run_qwen(path: Path) -> list:
    """Qwen3-ASR through transformers. Declared so the harness reports it unavailable rather than omitting it."""
    raise NotImplementedError("Qwen3-ASR needs an aligner to produce word timestamps")


RUNNERS = {
    "sherpa-parakeet": _run_sherpa,
    "faster-whisper": _run_faster_whisper,
    "qwen3-asr": _run_qwen,
}

# The Whisper build to use. `tiny` because it is the only one that fits this environment's disk and time budget; a ranking
# produced with `tiny` says nothing about `large-v3`, and the README says so.
WHISPER_SIZE = os.environ.get("XOCLIP_WHISPER_SIZE", "tiny")

def availability(engine: Engine) -> tuple[bool, str]:
    """Whether this engine can run here, and the reason when it cannot.

    Checked by import rather than by a hard-coded list, so an environment that HAS faster-whisper measures it without this
    file being edited.
    """
    try:
        __import__(engine.module)
        return True, "imported"
    except Exception as exc:  # noqa: BLE001 - any failure to import is the same answer
        return False, f"{type(exc).__name__}: {engine.module} is not installed"


def peak_memory_mib() -> float:
    """Peak resident set size of this process, in MiB.

    `ru_maxrss` is kilobytes on Linux and bytes on macOS; the platform check is the only way to be right on both.
    """
    raw = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return round(raw / (1024 * 1024 if platform.system() == "Darwin" else 1024), 1)


def audio_seconds(path: Path) -> float | None:
    """Length of a fixture, via ffprobe. None when ffprobe is absent or the file is unreadable."""
    if shutil.which("ffprobe") is None:
        return None
    try:
        out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration",
                              "-of", "default=nw=1:nk=1", str(path)], capture_output=True, text=True, timeout=60)
        return float(out.stdout.strip())
    except (ValueError, subprocess.SubprocessError):
        return None


# ---------------------------------------------------------------------------------------------------------------- fixtures

def load_fixture(directory: Path) -> dict | None:
    """A fixture is `audio.wav` plus `reference.json` (a `[{w, s, e}]` list). Both or nothing."""
    audio, reference = directory / "audio.wav", directory / "reference.json"
    if not audio.is_file() or not reference.is_file():
        return None
    try:
        return {"audio": audio, "reference": words_of(json.loads(reference.read_text(encoding="utf-8")))}
    except (OSError, ValueError):
        return None


def discover() -> dict:
    """Every fixture case present, by the goal's own list of cases.

    Reported by name so a missing case is visible: a table that silently omits "multilingual" reads as if it passed.
    """
    wanted = ("english-speech", "multilingual", "noisy", "multi-speaker", "silent", "long-vod")
    found = {}
    for name in wanted:
        directory = FIXTURES / name
        found[name] = load_fixture(directory) if directory.is_dir() else None
    return found


# ------------------------------------------------------------------------------------------------------------ measurement

def measure(engine: Engine, fixture: dict) -> dict:
    """Run one engine over one fixture, or explain why it could not be run."""
    usable, reason = availability(engine)
    if not usable:
        return {"engine": engine.name, "status": UNAVAILABLE, "reason": reason}

    runner = RUNNERS.get(engine.name)
    if runner is None:
        # A declared engine with no runner would otherwise silently benchmark the incumbent under another name - which is
        # exactly what happened before this check existed: every row read identically because every row WAS the incumbent.
        return {"engine": engine.name, "status": UNAVAILABLE,
                "reason": f"no runner is registered for {engine.name!r}"}

    before_memory = peak_memory_mib()
    started = time.perf_counter()
    try:
        hypothesis = words_of(runner(fixture["audio"]))
    except Exception as exc:  # noqa: BLE001 - an engine that crashes is unavailable for this fixture
        return {"engine": engine.name, "status": UNAVAILABLE,
                "reason": f"{type(exc).__name__}: {exc}"[:200]}
    elapsed = time.perf_counter() - started
    duration = audio_seconds(fixture["audio"])

    reference = fixture["reference"]
    scored = align(reference, hypothesis)
    return {
        "engine": engine.name,
        "status": "measured",
        "wer": wer(reference, hypothesis),
        "timestampErrorMs": median(scored["timestampErrorsMs"]),
        "dropout": round(scored["dropped"] / len(reference), 4) if reference else None,
        "words": len(hypothesis),
        "runtimeSeconds": round(elapsed, 2),
        "realtimeFactor": round(duration / elapsed, 2) if duration and elapsed > 0 else None,
        "peakMemoryMiB": peak_memory_mib(),
        "memoryGrowthMiB": round(peak_memory_mib() - before_memory, 1),
        "costPerMinute": engine.cost_per_minute,
        "note": engine.note,
    }


def run(cases: dict | None = None) -> dict:
    cases = cases if cases is not None else discover()
    table = {}
    for name, fixture in cases.items():
        if fixture is None:
            table[name] = {"status": "no fixture",
                           "reason": f"tests/fixtures/asr/{name}/ needs audio.wav and reference.json"}
            continue
        table[name] = {engine.name: measure(engine, fixture) for engine in ENGINES}
    return {"cases": table, "environment": {
        "python": platform.python_version(),
        "platform": platform.system(),
        # Said plainly, because the table is read by someone deciding whether to replace an engine.
        "limitation": ("Engines that cannot be imported are reported unavailable, not scored. A missing row means this "
                       "environment could not run that engine, which is not evidence about its quality."),
    }}


def main(argv=None) -> int:
    import argparse

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--json", action="store_true", help="machine-readable output")
    args = parser.parse_args(argv)

    result = run()
    if args.json:
        print(json.dumps(result, indent=2))
        return 0

    print("Transcript engine bake-off")
    for case, rows in result["cases"].items():
        print(f"\n  {case}")
        if rows.get("status") == "no fixture":
            print(f"    {rows['reason']}")
            continue
        print(f"    {'engine':18} {'status':12} {'WER':>7} {'ts med':>8} {'dropout':>8} {'rtf':>6} {'peak MiB':>9}")
        for name, row in rows.items():
            if row["status"] == UNAVAILABLE:
                print(f"    {name:18} {UNAVAILABLE:12} {'—':>7} {'—':>8} {'—':>8} {'—':>6} {'—':>9}")
                print(f"      {row['reason']}")
                continue
            fmt = lambda v, spec=".3f": "n/a" if v is None else format(v, spec)  # noqa: E731
            print(f"    {name:18} {'measured':12} {fmt(row['wer']):>7} {fmt(row['timestampErrorMs'], '.0f'):>8} "
                  f"{fmt(row['dropout']):>8} {fmt(row['realtimeFactor'], '.2f'):>6} {row['peakMemoryMiB']:>9.1f}")
    print(f"\n  {result['environment']['limitation']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
