import json, sys
# Split a known sentence into words with proportional timings from the measured audio duration.
def words(text, duration):
    tokens = text.split()
    # Weight by length, which tracks how long espeak takes per word closely enough that a WER/timestamp metric is meaningful.
    weights = [max(1, len(t)) for t in tokens]
    total = sum(weights)
    out, t = [], 0.0
    for tok, w in zip(tokens, weights):
        span = duration * w / total
        out.append({"w": tok, "s": round(t, 3), "e": round(t + span, 3)})
        t += span
    return out

def dur(path):
    import subprocess
    return float(subprocess.run(["ffprobe","-v","error","-show_entries","format=duration","-of","csv=p=0",path],
                                capture_output=True, text=True).stdout.strip())

base = sys.argv[1]
pairs = {
    "english-speech": "the octopus escaped the tank and nobody noticed",
    "multilingual": "bonjour tout le monde ceci est un test de transcription",
    "silent": "",
}
for name, text in pairs.items():
    path = f"{base}/{name}/audio.wav"
    d = dur(path)
    json.dump(words(text, d) if text else [], open(f"{base}/{name}/reference.json","w"), indent=2)
    print(name, "->", len(words(text,d)) if text else 0, "words,", round(d,2), "s")
