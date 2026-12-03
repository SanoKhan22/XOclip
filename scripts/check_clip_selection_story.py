"""Run XOclip's recorded selector on five minutes of invented, timestamped text."""

import argparse
import json
import re
import sys
from pathlib import Path
from time import perf_counter
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


def timed_words(story):
    """Estimate word boundaries within each scripted 15-second block."""
    words = []
    for minutes, seconds, paragraph in re.findall(r"^\[(\d\d):(\d\d)\] (.+)$", story, re.MULTILINE):
        start = 60 * int(minutes) + int(seconds)
        tokens = paragraph.split()
        seconds_per_word = 14.5 / len(tokens)
        for index, word in enumerate(tokens):
            words.append({"w": word, "s": round(start + index * seconds_per_word, 2),
                          "e": round(start + (index + 0.9) * seconds_per_word, 2)})
    return words


def evaluate(story, model):
    from studio import ai, brain

    provider = {"calls": 0}

    def call_once(prompt, *, schema, purpose):
        if provider["calls"]:
            raise RuntimeError("The story evaluation is limited to one selection call.")
        provider["calls"] += 1
        started = perf_counter()
        try:
            answer, sent, received = ai.call(model, prompt, schema, timeout=30)
        except Exception as error:
            provider["error"] = type(error).__name__
            raise
        finally:
            provider["elapsed_ms"] = round((perf_counter() - started) * 1000)
        provider.update(tokens_in=sent, tokens_out=received,
                        proposed=len(answer) if isinstance(answer, list) else None)
        if isinstance(answer, list):
            provider["proposals"] = [
                {**{key: candidate.get(key) for key in ("title", "score", "start", "end", "payoff_end")},
                 "fields": list(candidate)}
                for candidate in answer if isinstance(candidate, dict)
            ]
        return answer, model, sent + received

    boundaries = []
    snap = brain._snap

    def trace_snap(candidate, *args, **kwargs):
        final_start, final_end = snap(candidate, *args, **kwargs)
        boundaries.append({"title": candidate.get("title"), "score": candidate.get("score"),
                           "proposed_start": candidate["start"], "proposed_end": candidate["end"],
                           "payoff_end": candidate.get("payoff_end"), "adjusted_start": final_start,
                           "adjusted_end": final_end})
        return final_start, final_end

    words = timed_words(story)
    # The fixture has no audio measurements to justify loudness-based candidates.
    with (patch.object(brain, "ask_ai", call_once), patch.object(brain, "_snap", trace_snap)):
        clips, selection = brain.find_clips(words, [], 300, title="The Library That Wouldn't Open",
                                            max_clips=6, min_len=15, max_len=60, log=lambda _: None)
    return {"requested_model": model, "source_seconds": 300, "words": len(words), "provider": provider,
            "selection": selection, "boundaries": boundaries, "clips": sorted(clips, key=lambda clip: -clip["score"])}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("model", help="Exact model ID for the configured Studio provider")
    args = parser.parse_args()
    story = Path(__file__).resolve().parents[1] / "tests" / "fixtures" / "clip-selection-story.md"
    print(json.dumps(evaluate(story.read_text(encoding="utf-8"), args.model), indent=2))


if __name__ == "__main__":
    main()
