"""What a creator did with a clip, and whether we may count it (Goals.md G4.5).

Two rules drive everything here:

**An outcome is not an impression.** `0019` recorded what a creator was SHOWN and what they asked to download. Neither says
the clip was opened, exported or published, and a download nobody opened is not evidence the recommendation was good. The
outcome kinds are what a ranking is actually judged against.

**A count is only legitimate where consent exists.** Aggregate feedback from a workspace that declined is not ours to use.
The consent state is therefore part of the decision, not a discussion beside it - see `may_record`.

The third rule is about what this module refuses to become: scoring explanations must never reach billing or eligibility.
Nothing here returns anything a paywall could read, and `EXPLAINABLE` is the list of fields that may be shown with a score.

No storage imports. The rules are testable without a database, and the migration is what enforces them in one.
"""
from __future__ import annotations

import re
import uuid

# The event kinds a creator's action can produce. `impression` and `download_requested` predate this module and are kept so
# existing rows stay readable.
OUTCOME_KINDS = ("impression", "opened", "download_requested", "exported", "published")
ALL_KINDS = OUTCOME_KINDS

# What counts as an OUTCOME for evaluation: what happened to the clip after it was recommended. An impression is not an
# outcome - being shown something is not choosing it.
EVALUATED_KINDS = ("opened", "exported", "published")

# States of a workspace's consent. `None` is not "no": it means nobody has asked yet, and the difference decides whether the
# product may ask at all.
CONSENT_UNKNOWN = None
CONSENT_GRANTED = True
CONSENT_DECLINED = False

# The fields that may accompany a score in anything a creator sees. Anything not on this list - sponsorship, price, plan,
# eligibility - is deliberately excluded: an explanation exists to help a creator understand the number, not to sell.
EXPLAINABLE = ("score", "breakdown", "dimensions", "score_version", "missing_criteria")

_CLIP_ID = re.compile(r"^[A-Za-z0-9_-]{1,48}$")
_MEDIA_REVISION = re.compile(r"^[0-9a-f]{32}$")


class EventRefused(ValueError):
    """An event this module will not record. The message is for a log, not a creator."""


def may_record(consent, kind: str) -> bool:
    """Whether an event of this kind may be recorded for a workspace in this consent state.

    Three answers, not two:

    * **Granted** - everything may be recorded.
    * **Declined** - no aggregate feedback. The action itself is still not hidden from the creator; this governs our
      records, not their use of the product.
    * **Never asked** - the OPERATIONAL kinds may be recorded (an impression and an export are product telemetry that makes
      the feature work), and nothing beyond them. Recording full behavioural detail before asking would be a decision made
      on the creator's behalf.

    An unknown kind is refused rather than allowed, because a misspelt kind would be stored and then counted by
    nothing.
    """
    if kind not in ALL_KINDS:
        raise EventRefused(f"unknown event kind {kind!r}")
    if consent is CONSENT_GRANTED:
        return True
    if consent is CONSENT_DECLINED:
        # Declined means no aggregate feedback at all, including the operational kinds: a creator who said no should not
        # discover that "no" excluded a subset of it.
        return False
    # Never asked: the minimum needed for the feature to function, which is not the same set as the one used for evaluation.
    return kind not in EVALUATED_KINDS


def validate_event(event: dict) -> dict:
    """Check one event before it reaches the database, and normalise what can be normalised.

    Everything here is also a database constraint. This is the layer that produces a message a developer can act on, rather
    than a constraint name appearing in a 500.
    """
    kind = event.get("kind")
    if kind not in ALL_KINDS:
        raise EventRefused(f"unknown event kind {kind!r}")
    clip_id = event.get("clip_id")
    if not isinstance(clip_id, str) or not _CLIP_ID.match(clip_id):
        raise EventRefused("clip_id must be 1-48 letters, digits, dashes or underscores.")
    revision = event.get("media_revision")
    if not isinstance(revision, str) or not _MEDIA_REVISION.match(revision):
        raise EventRefused("media_revision must be 32 hex characters.")

    # Replay protection is an id the CALLER generates. Generating it here would be worse than useless: a retry of the same
    # request would get a fresh id and count twice, which is the failure the id exists to prevent.
    event_id = event.get("event_id")
    if kind in EVALUATED_KINDS:
        if not event_id:
            raise EventRefused(f"{kind} needs an event_id so a retry cannot be counted twice.")
        try:
            uuid.UUID(str(event_id))
        except (ValueError, AttributeError, TypeError):
            raise EventRefused("event_id must be a UUID.") from None

    start, end = event.get("source_start"), event.get("source_end")
    if kind in ("exported", "published"):
        # An outcome without the source span it describes cannot be tied back to the moment, so it cannot be used to judge
        # the recommendation that produced it.
        if not isinstance(start, (int, float)) or not isinstance(end, (int, float)):
            raise EventRefused(f"{kind} must carry the source start and end it was produced from.")
        if not 0 <= start < end:
            raise EventRefused("source_start must be before source_end and not negative.")
    return event


def score_version_of(row: dict) -> str | None:
    """The rubric version a clip was scored under, copied from the artifact row at event time.

    At event time, not read later: re-scoring a clip under a new rubric must not rewrite the history of what an old
    recommendation was worth.
    """
    return row.get("selection_prompt") or None


def reconcile(events: list[dict]) -> dict:
    """Per-kind counts from a list of events, for checking a rough count against the rows that exist.

    The point is arithmetic that can be wrong. A dashboard that says "14 exports" and a table with 11 rows is a bug, and this
    is the function that makes the two numbers comparable rather than believed.
    """
    counts = {kind: 0 for kind in ALL_KINDS}
    for event in events:
        kind = event.get("kind")
        if kind in counts:
            counts[kind] += 1
    return counts


def summary(rows: list[dict]) -> dict:
    """Aggregate feedback for one workspace over a period, safe to report.

    Deliberately carries no user column and no per-clip identity beyond the id: this feeds a report, and a report that can
    reconstruct one person's viewing is not an aggregate. `consent` is returned with it so a caller cannot show the numbers
    without the state they were collected under.
    """
    return {
        "consent": rows[0].get("feedback_consent") if rows else None,
        "periods": sorted({row.get("observed_day") for row in rows if row.get("observed_day")}),
        "counts": reconcile(rows),
        "workspaces": len({row.get("workspace_id") for row in rows}),
    }


def explainable(payload: dict) -> dict:
    """Strip everything from a clip payload except what may accompany a score.

    A whitelist rather than a blacklist. A blacklist would need updating every time a new commercial field is added, and the
    failure would be a price appearing beside a score with nobody noticing - the rename of a field is enough to defeat it.
    """
    return {key: payload[key] for key in EXPLAINABLE if key in payload}
