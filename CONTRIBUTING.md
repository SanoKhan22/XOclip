# Contributing to XOclip

Thanks for helping. Two rules matter more than style.

## 1. Never copy code from a project with the wrong licence

| Project | Licence | May we paste it? |
|---|---|---|
| OpenShorts, ClipsAI, OpenSource Clipping | MIT | yes, with attribution |
| SupoClip | Non-commercial | **no** |
| Postiz, TryPost | AGPL-3.0 | **no** (network use = distribution) |
| AutoClipper | none | **no** |

Ideas are fine to re-implement. Code is not fine to paste. If you are unsure, ask in the pull request.

## 2. Measure before you claim

Every performance claim in a pull request needs one number and one sentence about how it was measured, taken on an
idle machine (`docker stats`, `uptime`). A claim without a number will be asked for one.

## Running the tests

```bash
python tests/run.py            # starts a throwaway copy on a spare port, then deletes it
python -m py_compile studio/*.py
```

The suite needs no keys and never touches your real data.

## What a good change looks like

- One behaviour per commit, with the reason in the message (not the diff).
- Comments in plain language for people who do not program — that is a project rule, not a preference.
- A new test for every bug fixed. If the bug was "two clips shared the same footage", the test names that.
- Nothing that makes a clip slower without saying what it buys.

## Reporting a bad clip

Attach the job id and the end of `data/logs/trace.jsonl` for that job. The trace is the only thing that makes a bad
clip debuggable, and it contains no personal data.
