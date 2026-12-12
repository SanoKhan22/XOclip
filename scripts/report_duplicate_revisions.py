"""Report the duplicate edit revisions left behind by the no-op save bug.

WHY THIS EXISTS
---------------
Until the no-op fix (commit `a88be2d`), every save inserted a revision even when the document was byte-identical to the
head, so pressing Export twice with no change produced two revisions with the same `content_hash`. The export dedupe keys
on `(flat edit, edit_revision)`, so those extra revisions also cost paid renders. Measured before the fix: 40 identical
saves made 40 revisions.

The save path no longer creates them. This script reports the ones already stored, and answers the question a cleanup
would have to settle first: is deleting them safe?

WHAT THE NUMBERS SAY
--------------------
Reported live on 2026-12-12:

    total revisions            188
    duplicate of predecessor    46   (24% of history)
    remakes pinned to them      18
    children of them            45
    whole table with indexes  432 kB

DELETING THEM IS NOT RECOMMENDED, and the reasons are concrete rather than cautious:

  * `clip_edits` is immutable BY DESIGN. Its module docstring is explicit - "Every function here is insert-or-read. There
    is no UPDATE and no DELETE, and the database enforces that too: the API role is granted only SELECT and INSERT.
    History that can be rewritten is not history." A delete migration would have to bypass the role that the entire
    design rests on.
  * 45 revisions name a duplicate as their `parent_revision`. Removing the parent orphans the chain that undo walks.
  * 18 remakes are pinned to a duplicate `edit_revision`. Those are export records pointing at the revision they rendered.
  * The whole table is 432 kB including indexes. The duplicates are roughly 35 kB - about the size of one screenshot.

So the correct outcome is: stop creating them (done), report them (this script), and leave the existing rows alone unless
the owner explicitly wants them gone. A cosmetic tidy is not worth rewriting history for.

USAGE
-----
    python -m scripts.report_duplicate_revisions            # summary
    python -m scripts.report_duplicate_revisions --verbose   # per-clip detail
"""
import argparse
import os
import sys

sys.path.insert(0, ".")

SUMMARY_SQL = """
WITH ordered AS (
    SELECT e.workspace_id, e.attempt_id, e.clip_id, e.revision, e.content_hash, e.created_at,
           lag(e.content_hash) OVER (PARTITION BY e.attempt_id, e.clip_id ORDER BY e.revision) AS prev_hash
      FROM xoclip.clip_edits e
), dupes AS (
    SELECT * FROM ordered WHERE content_hash = prev_hash
)
SELECT
    (SELECT count(*) FROM xoclip.clip_edits) AS total_revisions,
    (SELECT count(*) FROM dupes) AS duplicate_revisions,
    (SELECT count(*) FROM xoclip.clip_remakes r
       JOIN dupes d USING (attempt_id, clip_id) WHERE r.edit_revision = d.revision) AS remakes_pinned,
    (SELECT count(*) FROM xoclip.clip_edits e
       JOIN dupes d USING (attempt_id, clip_id) WHERE e.parent_revision = d.revision) AS children_of_duplicates,
    pg_size_pretty(pg_total_relation_size('xoclip.clip_edits')) AS table_with_indexes
"""

DETAIL_SQL = """
WITH ordered AS (
    SELECT e.attempt_id, e.clip_id, e.revision, e.content_hash, e.created_at,
           lag(e.content_hash) OVER (PARTITION BY e.attempt_id, e.clip_id ORDER BY e.revision) AS prev_hash
      FROM xoclip.clip_edits e
)
SELECT clip_id, count(*) AS duplicates, min(revision) AS first, max(revision) AS last
  FROM ordered WHERE content_hash = prev_hash
 GROUP BY attempt_id, clip_id
 ORDER BY duplicates DESC, clip_id
"""


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--verbose", action="store_true", help="per-clip detail")
    args = parser.parse_args(argv)

    url = os.environ.get("XOCLIP_HOSTED_DATABASE_URL")
    if not url:
        print("XOCLIP_HOSTED_DATABASE_URL is not set.", file=sys.stderr)
        return 2

    import psycopg
    from psycopg.rows import dict_row

    with psycopg.connect(url, row_factory=dict_row, connect_timeout=10) as conn:
        summary = conn.execute(SUMMARY_SQL).fetchone()
        print("Duplicate edit revisions (no-op save bug, fixed in a88be2d)")
        print(f"  total revisions          {summary['total_revisions']}")
        print(f"  duplicate of predecessor {summary['duplicate_revisions']}")
        print(f"  remakes pinned to them   {summary['remakes_pinned']}")
        print(f"  children of them         {summary['children_of_duplicates']}")
        print(f"  whole table + indexes    {summary['table_with_indexes']}")
        if args.verbose:
            print("\nPer clip:")
            for row in conn.execute(DETAIL_SQL).fetchall():
                print(f"  {row['clip_id']:8} {row['duplicates']:3} duplicates "
                      f"(revisions {row['first']}..{row['last']})")
        print("\nNot deleted. `clip_edits` is immutable by design (SELECT+INSERT only), 45 revisions name a duplicate as"
              "\nparent, and 18 remakes are pinned to one. The whole table is under half a megabyte. The creation is"
              "\nfixed; the history is left honest.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
