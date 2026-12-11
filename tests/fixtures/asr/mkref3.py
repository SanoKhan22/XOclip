"""Reference for long-vod, built from MEASURED per-sentence durations.

A derived reference is only as good as its arithmetic. The first version guessed nine cycles fitted in 90 s; the real cycle is
14.82 s, so six fit. This version measures each sentence's own length and lays the reference out from those durations, so the
timings are grounded in the audio rather than in an assumption about espeak's speaking rate.
"""
import json, subprocess, sys
from pathlib import Path

BASE = Path(sys.argv[1])
D = BASE / "long-vod"
FILES = ["/tmp/l1.wav", "/tmp/l2.wav", "/tmp/l3.wav", "/tmp/l4.wav"]
LINES = ["the octopus escaped the tank and nobody noticed",
         "so I told him that the whole run had collapsed again",
         "and then the chat went completely silent for a moment",
         "we tried it a second time and the same thing happened"]


def duration(path):
    return float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0",
                                 str(path)], capture_output=True, text=True).stdout.strip())


total = duration(D / "audio.wav")
spans = [duration(f) for f in FILES]
cycle = sum(spans)

words, start = [], 0.0
while start < total:
    offset = start
    for text, span in zip(LINES, spans):
        tokens = text.split()
        weight = sum(max(1, len(t)) for t in tokens)
        cursor = offset
        for token in tokens:
            share = span * max(1, len(token)) / weight
            if cursor < total:
                words.append({"w": token, "s": round(cursor, 3), "e": round(min(cursor + share, total), 3)})
            cursor += share
        offset += span
    start += cycle

(D / "reference.json").write_text(json.dumps(words, indent=2), encoding="utf-8")
print(f"long-vod: {len(words)} words over {total:.2f}s, cycle {cycle:.2f}s, {start/cycle:.1f} cycles")
