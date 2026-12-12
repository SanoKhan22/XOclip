"""Seed each clip's stored document with the hook that only ever lived on the artifact row.

THE GAP THIS CLOSES
-------------------
The heading used to live only in `clip_artifacts.hook`. It never entered the edit document, so the moment an editor switched
its preview from the rendered mp4 to the live canvas the heading vanished, and exports dropped it too - every stored remake
row recorded `edit_hook: null`.

The schema now carries `document.hook`. A clip with NO stored document is already covered: `from_clip` derives revision 0
from the artifact and carries the heading. The gap is every clip that HAS a saved document, because that document predates
the field and therefore reads as "no hook".

WHAT IT DOES, AND WHAT IT DELIBERATELY DOES NOT
-----------------------------------------------
It does NOT rewrite a stored revision. A revision is an immutable record of what a creator saved; editing one in place
would make the history lie and leave `content_hash` disagreeing with its own document.

Instead it APPENDS one revision per affected clip carrying the heading, labelled `hook migration` so the change is
identifiable in history. That keeps undo honest (walking back reaches the pre-migration document), and the export dedupe
sees a new revision exactly as it would for any other edit.

Idempotent: a clip whose head document already carries a heading, or whose artifact has none, is skipped.
"""
import uuid
from collections import Counter

from ..api.edl import EdlDocument, hash_document
from ..data import edits

MIGRATION_LABEL = "hook migration"


def _rows(conn):
    """Clips that have BOTH a stored document and an artifact heading, with their current head."""
    return conn.execute(
        """
        -- `workspace_id` lives on `clip_edits`, not on the artifact row: an artifact is identified by
        -- (attempt_id, clip_id) and the job that produced it is what carries the workspace.
        SELECT e.workspace_id, c.attempt_id, c.clip_id, c.hook AS artifact_hook,
               e.revision, e.document, e.created_by
          FROM xoclip.clip_artifacts c
          JOIN LATERAL (
                 SELECT x.workspace_id, x.revision, x.document, x.created_by
                   FROM xoclip.clip_edits x
                  WHERE x.attempt_id = c.attempt_id AND x.clip_id = c.clip_id
                  ORDER BY x.revision DESC LIMIT 1
               ) e ON true
         WHERE c.deleted_at IS NULL
           AND c.hook IS NOT NULL AND btrim(c.hook) <> ''
         ORDER BY c.attempt_id, c.clip_id
        """
    ).fetchall()


def needs(text, document) -> bool:
    """True when this document does not already carry the heading."""
    current = ((document or {}).get("hook") or {}).get("text") or ""
    return current.strip() != str(text or "").strip()


def backfill(conn, *, dry_run: bool = False, limit: int | None = None, log=print) -> dict:
    """Append a hook-bearing revision for every clip whose stored document lacks one.

    Returns counts rather than raising on a single bad row: one clip with an unreadable document must not stop the rest
    of the repair, and the caller needs to know it was skipped.
    """
    counts: Counter = Counter()
    rows = _rows(conn)
    if limit:
        rows = rows[:limit]
    for row in rows:
        if not needs(row["artifact_hook"], row["document"]):
            counts["already"] += 1
            continue
        document = dict(row["document"] or {})
        document["hook"] = {"kind": "text", "text": row["artifact_hook"].strip()}
        try:
            validated = EdlDocument.validate(document)
        except ValueError as refusal:
            # Never store a document the API would refuse - that would make the clip unopenable in the editor.
            counts["refused"] += 1
            log(f"  refused {row['clip_id']}: {refusal}")
            continue
        if dry_run:
            counts["would_append"] += 1
            log(f"  would append revision {row['revision'] + 1} for {row['clip_id']}: hook={row['artifact_hook']!r}")
            continue
        # Under the clip lock, and re-reading the head, so a concurrent save cannot be overwritten and a repeated run
        # cannot skip a revision number.
        edits.lock_clip(conn, row["attempt_id"], row["clip_id"])
        head = edits.head(conn, row["workspace_id"], row["attempt_id"], row["clip_id"])
        if head is None or head["revision"] != row["revision"]:
            counts["changed_underneath"] += 1
            continue
        if not needs(row["artifact_hook"], head["document"]):
            counts["already"] += 1
            continue
        edits.insert(conn, row["workspace_id"], row["attempt_id"], row["clip_id"],
                     revision=head["revision"] + 1, parent_revision=head["revision"],
                     document=validated, content_hash=hash_document(validated),
                     mutation_id=uuid.uuid4(), label=MIGRATION_LABEL, created_by=row["created_by"])
        counts["appended"] += 1
    return dict(counts)
