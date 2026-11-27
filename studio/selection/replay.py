"""Compare a saved video's clips with a transcript-only run of the recorded selector."""
import argparse
import json
from pathlib import Path
import sys
import tempfile

from .. import config
from .inputs import replay_inputs
from .recorded import select


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("words", type=Path, help="path to the job's words.json")
    parser.add_argument("--limit", type=int, choices=range(21), metavar="0..20",
                        help="use zero for Auto, or an explicit maximum")
    args = parser.parse_args()
    metadata = args.words.with_name("job.json")
    job = json.loads(metadata.read_text(encoding="utf-8")) if metadata.exists() else {}
    options = {"min_len": 15, "max_len": 60, "max_clips": 0, **job.get("options", {})}
    if args.limit is not None:
        options["max_clips"] = args.limit
    words, levels, statics, offset, end = replay_inputs(args.words, options, job.get("duration"))
    if not args.words.with_name("loud.json").exists():
        print("Older job: replay uses transcript only. Loudness and static ranges were not saved.", file=sys.stderr)
    if words and not config.ai_ready():
        parser.error("Set up an AI provider to review the transcript.")
    with tempfile.TemporaryDirectory() as folder:
        result = select(words, levels, offset, end, options, job.get("title", ""), job.get("game", ""),
                        folder, lambda message, fraction: print(message, file=sys.stderr), statics)
    def summary(clips):
        return [{k: c.get(k) for k in ("start", "end", "title", "score")} for c in clips]

    print(json.dumps({"saved_clips": summary(job.get("clips", [])), "replay_clips": summary(result["plan"]),
                      "replay_tokens": result["tokens"]}, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
