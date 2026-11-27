"""Map the saved clip audio onto the stream transcript clock."""
from bisect import bisect_left
from difflib import SequenceMatcher
import re

import numpy as np

from .. import media, transcribe

PAD = 8  # keep a little audio and video either side so the clip can be retrimmed


def align(session, src, guess, dur):
    """Where `src` really starts on the transcript clock. The video pieces and the audio feed keep separate
    clocks that drift apart, so transcribe the clip's own audio and line its words up with the live words.
    Local speech model only: no AI calls."""
    def key(word):
        return re.sub(r"[^\w]", "", word["w"].casefold())

    heard = []
    wav = src.with_suffix(".wav")
    try:
        media.extract_audio(src, wav)
        heard = transcribe.transcribe(media.load_audio(wav))
        with session.lock:
            first = bisect_left(session.words, guess - 15, key=lambda word: word["s"])
            last = bisect_left(session.words, guess + dur + 15, key=lambda word: word["s"])
            near = session.words[first:last]
        matches = SequenceMatcher(None, list(map(key, heard)), list(map(key, near)), autojunk=False)
        diffs = [near[b + i]["s"] - heard[a + i]["s"]
                 for a, b, size in matches.get_matching_blocks() if size >= 3
                 for i in range(size)]
        close = [d for d in diffs if abs(d - guess) < 8]
        if len(close) >= 4:
            offset = float(np.median(close))
            if sum(abs(d - offset) <= 0.5 for d in close) >= max(4, len(close) * 0.7):
                return offset, heard
    except Exception:  # noqa: BLE001 - fall back to the piece clock
        pass
    finally:
        wav.unlink(missing_ok=True)
    return guess, heard
