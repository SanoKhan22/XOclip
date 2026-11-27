"""Save the evidence the reviewer saw, before rendering can refine the captions."""
import json
from pathlib import Path

import numpy as np


def save_inputs(folder, words, levels, statics, offset, end):
    folder = Path(folder)
    for name, value in (("selection-words.json", words),
                        ("loud.json", {"levels": levels.tolist(), "statics": statics,
                                       "offset": offset, "end": end})):
        path = folder / name
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(value, allow_nan=False), encoding="utf-8")
        tmp.replace(path)


def replay_inputs(path, options, duration):
    evidence = path.with_name("loud.json")
    snapshot = path.with_name("selection-words.json")
    words = json.loads((snapshot if evidence.exists() and snapshot.exists() else path).read_text(encoding="utf-8"))
    if evidence.exists():
        data = json.loads(evidence.read_text(encoding="utf-8"))
        return words, np.asarray(data["levels"], dtype=np.float32), data["statics"], data["offset"], data["end"]
    end = options.get("range_end") or duration or max((w["e"] for w in words), default=0)
    return words, [], [], options.get("range_start") or 0, end
