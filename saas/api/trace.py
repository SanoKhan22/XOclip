"""Name what a request spent its time on, without recording anything private.

Goals.md G0.2. `Server-Timing` already reported totals; this module supplies the vocabulary that turns
those totals into a diagnosis: which statement shape was slow, how much of the response was serialization,
which route was hit, and what kind of failure occurred.

Two rules hold everywhere here:
  * nothing derived from user content reaches a label — no query parameters, no object keys, no ids;
  * every series is bounded, so a metric cannot grow one entry per request.
"""

import re
from contextlib import contextmanager
from contextvars import ContextVar

_request_id: ContextVar[str | None] = ContextVar("api_request_id", default=None)

# The verbs worth separating. Anything else is labelled `other`, which keeps a hand-written statement from
# creating a new series.
_VERBS = ("select", "insert", "update", "delete", "with")
_TABLE = re.compile(r"\b(?:from|into|update|join)\s+(?:only\s+)?([a-z_][a-z0-9_.]*)", re.IGNORECASE)
_VERB = re.compile(r"^\s*(?:/\*.*?\*/\s*)*(select|insert|update|delete|with)\b", re.IGNORECASE | re.DOTALL)
MAX_LABEL = 64


def statement_label(sql: str) -> str:
    """A stable label for a statement's shape: verb plus table, never its text or parameters.

    The same query with different parameters must produce the same label, or every request becomes its own
    series and the measurement stops aggregating.
    """
    text = (sql or "").strip()
    verb_match = _VERB.match(text)
    verb = verb_match.group(1).lower() if verb_match else "other"
    if verb == "with":
        # A CTE hides the real target; keep the verb rather than reporting the CTE's own name.
        verb = "with"
    table = ""
    table_match = _TABLE.search(text)
    if table_match:
        # Drop a schema prefix so `xoclip.jobs` and `jobs` are one series.
        table = table_match.group(1).split(".")[-1].lower()
    label = f"{verb}:{table}" if table else verb
    # Anything outside a safe token could break a header or a log key.
    label = re.sub(r"[^a-z0-9_:-]", "", label.lower())[:MAX_LABEL]
    return label or "other"


@contextmanager
def record_statement(sql: str):
    """Add one statement's duration under its label."""
    # Imported here, not at module scope: `timing` imports this module for the request id, so a
    # top-level import would be circular. The local import costs nothing after the first call.
    from .timing import measure
    with measure(f"sql:{statement_label(sql)}"):
        yield


def error_family(exc: BaseException) -> str:
    """A bounded classification of a failure, never its message.

    A message can carry a token, a signed URL or a fragment of user content; the family cannot.
    """
    name = type(exc).__name__
    module = type(exc).__module__ or ""
    if module.startswith("psycopg"):
        if "Integrity" in name or name in ("UniqueViolation", "ForeignKeyViolation", "CheckViolation"):
            return "db:integrity"
        if "Operational" in name or "Connection" in name or "Timeout" in name:
            return "db:unavailable"
        return "db:error"
    if isinstance(exc, (ValueError, TypeError, KeyError)):
        return "invalid"
    if isinstance(exc, (TimeoutError,)):
        return "timeout"
    if isinstance(exc, RuntimeError):
        return "runtime"
    return "other"


_UUID = re.compile(r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")


def route(path: str) -> str:
    """A route label with identifiers collapsed, so one endpoint is one series.

    Prefers whatever the router already matched, but accepts a raw path for callers outside a request. A real
    identifier here is a UUID; a long opaque token is treated the same way. A short ordinary word is left alone,
    because collapsing it would merge unrelated routes.
    """
    if not path:
        return "/"
    return "/".join(
        "{}" if segment and (_UUID.match(segment) or segment.isdigit() or len(segment) >= 24)
        else segment
        for segment in path.split("/")
    )


@contextmanager
def serializing():
    """Measure the time spent turning a response into bytes.

    Kept separate from `sql` because on a bootstrap response serialization is not negligible and must not be
    blamed on the database.
    """
    from .timing import measure
    with measure("serialize"):
        yield


def bind(request_id: str) -> object:
    """Make the request id available to anything that runs during the request."""
    return _request_id.set(request_id)


def release(token) -> None:
    _request_id.reset(token)


def request_id() -> str | None:
    """The id of the request currently being served, or None outside a request."""
    return _request_id.get()
