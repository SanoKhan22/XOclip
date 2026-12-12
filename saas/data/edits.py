"""Storage for immutable edit revisions (Goals.md G2.3).

Every function here is insert-or-read. There is no UPDATE and no DELETE, and the database enforces that too: the API
role is granted only SELECT and INSERT on `xoclip.clip_edits`. History that can be rewritten is not history.
"""
from __future__ import annotations

from psycopg.types.json import Jsonb


COLUMNS = """revision, parent_revision, document, content_hash, mutation_id, label, created_at"""


# Why a save produced the revision it did. Recorded so "nothing needed doing" is distinguishable from "a write happened",
# which matters because a no-op save is what stops a duplicate render.
REASON_CREATED = "A new revision was stored."
REASON_UNCHANGED = "The document has not changed, so the saved revision was reused."
REASON_REPLAY = "This mutation already saved a revision, so it was returned again."


class SaveDecision:
    """What a save request should do. Pure, so the rules are testable without a database.

    `action` is one of:
      * `replay`    - this mutation id already landed; return that revision untouched.
      * `conflict`  - the caller's base is not the head; they must reconcile.
      * `unchanged` - the document matches the head exactly; store nothing.
      * `create`    - store a new revision.
    """

    __slots__ = ("action", "revision", "reason")

    def __init__(self, action: str, revision: int, reason: str):
        self.action = action
        self.revision = revision
        self.reason = reason

    def __eq__(self, other):
        return (isinstance(other, SaveDecision) and self.action == other.action
                and self.revision == other.revision and self.reason == other.reason)

    def __repr__(self):
        return f"SaveDecision({self.action!r}, {self.revision}, {self.reason!r})"


def decide_save(*, head_revision: int, head_hash: str | None, base_revision: int, digest: str,
                replayed: dict | None) -> SaveDecision:
    """Decide what to do with a save, in the order the checks must run.

    THE ORDER IS LOAD-BEARING:

    1. **Replay first.** A retried write that already landed must answer "the same revision". Checking the base before this
       would report a stale base for a write that is already stored, and the client would reconcile against a conflict
       that does not exist.
    2. **Base second.** A save built on a revision that is no longer the head is a conflict, and the caller must be told so
       rather than quietly given the current head as though their write had landed.
    3. **Content third, and on the CONTENT.** A client saving the same document repeatedly always sends a base equal to the
       head, so the base check passes and only the digest tells us there is nothing to do. This is the check whose absence
       made 40 identical saves create 40 revisions - and, because the export dedupe keys on the revision, 40 paid renders
       of one unchanged file.

    A missing head hash never matches. `head_hash=None` means "no revision stored yet", and treating that as equal to any
    digest would refuse the very first save.
    """
    if replayed is not None:
        return SaveDecision("replay", replayed["revision"], REASON_REPLAY)
    if base_revision != head_revision:
        return SaveDecision("conflict", head_revision, "This clip changed since it was opened.")
    if head_hash is not None and head_revision > 0 and head_hash == digest:
        return SaveDecision("unchanged", head_revision, REASON_UNCHANGED)
    return SaveDecision("create", head_revision + 1, REASON_CREATED)


def head(conn, workspace_id, attempt_id, clip_id):
    return conn.execute(
        f"""SELECT {COLUMNS} FROM xoclip.clip_edits
            WHERE workspace_id = %s AND attempt_id = %s AND clip_id = %s
            ORDER BY revision DESC LIMIT 1""",
        (workspace_id, attempt_id, clip_id),
    ).fetchone()


def by_revision(conn, workspace_id, attempt_id, clip_id, revision):
    return conn.execute(
        f"""SELECT {COLUMNS} FROM xoclip.clip_edits
            WHERE workspace_id = %s AND attempt_id = %s AND clip_id = %s AND revision = %s""",
        (workspace_id, attempt_id, clip_id, revision),
    ).fetchone()


def by_mutation(conn, workspace_id, mutation_id):
    """The revision a retried save already produced, if any.

    Scoped to the workspace, matching the unique index: a mutation id identifies one write in one tenant.
    """
    return conn.execute(
        f"""SELECT attempt_id, clip_id, {COLUMNS} FROM xoclip.clip_edits
            WHERE workspace_id = %s AND mutation_id = %s""",
        (workspace_id, mutation_id),
    ).fetchone()


def revisions(conn, workspace_id, attempt_id, clip_id, limit=50):
    return conn.execute(
        f"""SELECT {COLUMNS} FROM xoclip.clip_edits
            WHERE workspace_id = %s AND attempt_id = %s AND clip_id = %s
            ORDER BY revision DESC LIMIT %s""",
        (workspace_id, attempt_id, clip_id, limit),
    ).fetchall()


def insert(conn, workspace_id, attempt_id, clip_id, *, revision, parent_revision, document, content_hash,
           mutation_id, label, created_by):
    """Append one revision.

    `revision` is computed by the caller under the row lock (`lock_clip`) rather than by a sequence, because revisions
    are per clip and must be dense: a gap would make "revision 4" ambiguous.
    """
    return conn.execute(
        f"""INSERT INTO xoclip.clip_edits
              (workspace_id, attempt_id, clip_id, revision, parent_revision, document, content_hash,
               mutation_id, label, created_by)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
            RETURNING {COLUMNS}""",
        (workspace_id, attempt_id, clip_id, revision, parent_revision, Jsonb(document), content_hash,
         mutation_id, label, created_by),
    ).fetchone()


def lock_clip(conn, attempt_id, clip_id):
    """Serialise saves for one clip.

    The optimistic check (`base_revision == head`) is not enough on its own: two requests can both read head=3 and both
    try to write revision 4. The primary key would then reject one with a raw database error. Taking an advisory lock
    first turns that race into an ordered pair of requests, so the second sees the first's head and gets a clean 409.
    """
    conn.execute("SELECT pg_advisory_xact_lock(hashtext(%s))", (f"{attempt_id}:{clip_id}",))
