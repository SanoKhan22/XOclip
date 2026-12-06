"""Which build and region answered this request.

A report that cannot name the build it measured is not evidence. This module is the one place that
decides what a build is called, so a header, a log line and a test cannot disagree about it.

The rule throughout: never guess. An unset build is `unknown`, never an empty string or a plausible
default, because "unknown" is visibly a gap while "" reads as "there is no build" and "main" reads
as a fact.
"""

import os

UNKNOWN = "unknown"

# A header echo ends up in logs and in operator reports, so it is kept to a shape that cannot carry
# formatting or markup. A client-supplied id that fails this is replaced, not sanitised into
# something confusing.
_ID_ALLOWED = set("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._:-")
MAX_REQUEST_ID = 128


def _clean(value: str | None) -> str | None:
    if value is None:
        return None
    trimmed = value.strip()
    return trimmed or None


def revision() -> str:
    """The deployed build, or `unknown` when the deployment did not say."""
    return _clean(os.environ.get("XOCLIP_REVISION")) or UNKNOWN


def region() -> str | None:
    """Where this build runs, when the deployment said. Absent rather than guessed."""
    return _clean(os.environ.get("XOCLIP_REGION"))


def identity() -> dict[str, str]:
    """The build facts worth putting on a response or in a report."""
    facts = {"revision": revision()}
    where = region()
    if where:
        facts["region"] = where
    return facts


def matches(frontend: str | None, backend: dict[str, str]) -> bool | None:
    """Does a frontend build agree with this backend?

    `None` means it cannot be decided — an unknown build on either side is not a match and is not a
    mismatch. Reporting either would be a claim the evidence does not support.
    """
    if _clean(frontend) is None:
        return None
    if backend.get("revision", UNKNOWN) == UNKNOWN:
        return None
    return frontend.strip() == backend["revision"]


def request_id(supplied: str | None) -> str:
    """The id to answer with: the caller's when it is safe, otherwise a fresh one.

    A caller-supplied id is only echoed when it is short and plainly shaped. Anything else is
    dropped rather than rewritten, so a report never quotes a value the server silently altered.
    """
    from uuid import uuid4

    given = _clean(supplied)
    if given and len(given) <= MAX_REQUEST_ID and set(given) <= _ID_ALLOWED:
        return given
    return uuid4().hex
