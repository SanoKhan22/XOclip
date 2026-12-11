"""Reference transcripts for the five cases whose text is known exactly.

Timings are proportional to word length, which is close enough for a WER/timestamp comparison and is NOT claimed to be
frame-accurate: `eSpeak` does not report per-word onsets. The `long-vod` case is the English sentence repeated, and its
reference is laid out by repeating the same span, so the window logic is exercised across many windows rather than by a
different sentence.
"""
import json, subprocess, sys
from pathlib import Path

BASE = Path(sys.argv[1])


def duration(path):
    return float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration",
                                 "-of", "csv=p=0", str(path)], capture_output=True, text=True).stdout.strip())


def laid_out(tokens, total, offset=0.0, per=None):
    weights = [max(1, len(t)) for t in tokens]
    share = sum(weights)
    out, t = [], offset
    for token, weight in zip(tokens, weights):
        span = per if per is not None else total * weight / share
        out.append({"w": token, "s": round(t, 3), "e": round(t + span, 3)})
        t += span
    return out


CASES = {
    "english-speech": "the octopus escaped the tank and nobody noticed",
    "multilingual": "bonjour tout le monde ceci est un test de transcription",
    "noisy": "the octopus escaped the tank and nobody noticed",
    "multi-speaker": "so I told him the octopus escaped and he said that is impossible",
    "silent": "",
}

for name, text in CASES.items():
    path = BASE / name / "audio.wav"
    words = laid_out(text.split(), duration(path)) if text else []
    (BASE / name / "reference.json").write_text(json.dumps(words, indent=2), encoding="utf-8")
    print(f"{name:16} {len(words):3} words over {duration(path):.2f}s")

# long-vod: the same sentence repeated until the audio runs out, so every window has ground truth.
single = json.loads((BASE / "english-speech" / "reference.json").read_text(encoding="utf-8"))
total = duration(BASE / "long-vod" / "audio.wav")
period = 3.69
words, cycle = [], 0
while cycle * period < total:
    for word in single:
        start = word["s"] + cycle * period
        if start >= total:
            continue
        words.append({"w": word["w"], "s": round(start, 3), "e": round(min(word["e"] + cycle * period, total), 3)})
    cycle += 1
(BASE / "long-vod" / "reference.json").write_text(json.dumps(words, indent=2), encoding="utf-8")
print(f"{'long-vod':16} {len(words):3} words over {total:.2f}s")
