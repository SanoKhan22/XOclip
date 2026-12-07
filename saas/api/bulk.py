"""Bulk operations that act on exactly the ids given, and report each outcome.

G2.1 requires bulk select, delete, duplicate, share and favourite to be "scoped to exact IDs and authorized actions".
The danger this module is written around is the quiet one: a bulk delete that deletes everything matching a filter the
user had applied, because a list id arrived as "all". So the ids are an explicit, bounded list - never a predicate, a
query string or a sentinel - and every id is reported back as its own result.

Three deliberate properties:

- **bounded.** A request may name at most `MAX_BULK` ids. An unbounded list is a filter in disguise.
- **duplicates rejected, not deduplicated.** Silently collapsing duplicates hides a client bug and changes the count
  the caller receives; refusing says what was wrong.
- **partial success is explicit.** One protected clip must not fail the batch, and one failed clip must not look like
  a success, so every id gets its own outcome rather than a single boolean.
"""
from __future__ import annotations

MAX_BULK = 50


class BulkError(ValueError):
    """The request itself is wrong, so nothing was attempted."""


def validate(ids, *, max_bulk: int = MAX_BULK) -> list[str]:
    """Check the id list before anything is touched.

    Validation happens first and completely: a batch that fails halfway leaves the caller unsure what happened, which is
    the worst state for a destructive action.
    """
    if not isinstance(ids, (list, tuple)):
        raise BulkError("Send an explicit list of ids.")
    if not ids:
        raise BulkError("Select at least one item.")
    if len(ids) > max_bulk:
        raise BulkError(f"Select at most {max_bulk} items at a time.")
    seen = set()
    cleaned = []
    for item in ids:
        if not isinstance(item, str) or not item.strip():
            raise BulkError("Every id must be a non-empty string.")
        if item in seen:
            raise BulkError("The same id was sent twice.")
        seen.add(item)
        cleaned.append(item)
    return cleaned


def run(ids, action, *, max_bulk: int = MAX_BULK) -> dict:
    """Apply `action` to each id, independently, and report each result.

    `action(id)` returns None on success and raises to fail. A failure on one id is recorded and the batch continues:
    one protected clip in a selection of twenty should not prevent deleting the other nineteen, and the caller can see
    exactly which one refused.
    """
    cleaned = validate(ids, max_bulk=max_bulk)
    results = []
    for item in cleaned:
        try:
            action(item)
            results.append({"id": item, "ok": True})
        except Exception as failure:  # noqa: BLE001 - the point is to convert any failure into a per-id result
            results.append({"id": item, "ok": False, "reason": str(failure)[:200]})
    return {
        "requested": len(cleaned),
        "succeeded": sum(1 for r in results if r["ok"]),
        "failed": sum(1 for r in results if not r["ok"]),
        "results": results,
    }
