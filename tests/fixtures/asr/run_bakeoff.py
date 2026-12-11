"""Run the real bake-off: sherpa (incumbent) and faster-whisper (challenger) on the same fixtures.

Both engines transcribe the SAME synthesised audio, and both are scored against the SAME reference that produced it. That is
what makes the comparison legitimate: the ground truth is exact because the speech was generated from it.
"""
import json, sys, time
sys.path.insert(0, "/src")
from pathlib import Path

BASE = Path("/src/tests/fixtures/asr")
CASES = ["english-speech", "multilingual", "silent"]

def ref_words(name):
    return json.loads((BASE / name / "reference.json").read_text())

def run_sherpa(path):
    import numpy as np, soundfile as sf
    from studio import transcribe
    data, sr = sf.read(str(path), dtype="int16")
    assert sr == 16000
    return [{"w": w["w"], "s": w["s"], "e": w["e"]} for w in transcribe.transcribe(data)]

def run_whisper(path):
    from faster_whisper import WhisperModel
    model = WhisperModel("tiny", device="cpu", compute_type="int8")
    segments, info = model.transcribe(str(path), word_timestamps=True)
    out = []
    for seg in segments:
        for w in (seg.words or []):
            out.append({"w": w.word.strip(), "s": round(w.start, 3), "e": round(w.end, 3)})
    return out

ENGINES = {"sherpa-parakeet": run_sherpa, "faster-whisper": run_whisper}

def norm(t):
    import unicodedata, re
    t = unicodedata.normalize("NFKC", t or "").lower()
    return re.sub(r"[^a-z0-9']+", "", t)

def align(ref, hyp):
    a, b = [norm(w["w"]) for w in ref], [norm(w["w"]) for w in hyp]
    R, C = len(a)+1, len(b)+1
    cost = [[0]*C for _ in range(R)]
    for i in range(R): cost[i][0] = i
    for j in range(C): cost[0][j] = j
    for i in range(1,R):
        for j in range(1,C):
            cost[i][j] = min(cost[i-1][j-1] + (0 if a[i-1]==b[j-1] and a[i-1] else 1),
                             cost[i-1][j]+1, cost[i][j-1]+1)
    i, j, matches = len(a), len(b), []
    while i>0 and j>0:
        if a[i-1]==b[j-1] and a[i-1] and cost[i][j]==cost[i-1][j-1]:
            matches.append((i-1,j-1)); i-=1; j-=1
        elif cost[i][j]==cost[i-1][j-1]+1: i-=1; j-=1
        elif cost[i][j]==cost[i-1][j]+1: i-=1
        else: j-=1
    matches.reverse()
    ts = [abs(ref[x]["s"]-hyp[y]["s"])*1000 for x,y in matches]
    return cost[-1][-1], len(matches), len(a), ts

results = {}
for case in CASES:
    ref = ref_words(case)
    path = BASE / case / "audio.wav"
    results[case] = {}
    for name, fn in ENGINES.items():
        try:
            t0 = time.perf_counter()
            hyp = fn(path)
            elapsed = time.perf_counter() - t0
        except Exception as e:
            results[case][name] = {"status": "unavailable", "reason": f"{type(e).__name__}: {e}"[:160]}
            continue
        errors, matched, total, ts = align(ref, hyp)
        median = sorted(ts)[len(ts)//2] if ts else None
        results[case][name] = {
            "status": "measured",
            "wer": round(errors/total, 4) if total else None,
            "timestampErrorMs": round(median, 1) if median is not None else None,
            "dropout": round((total-matched)/total, 4) if total else None,
            "words": len(hyp), "referenceWords": total,
            "runtimeSeconds": round(elapsed, 2),
            "transcript": " ".join(w["w"] for w in hyp)[:120],
        }
print(json.dumps(results, indent=2))
