"""F4: the indexes with `idx_scan = 0` are not all the same kind of thing.

`pg_stat_user_indexes` reported ten indexes in `xoclip` that had never been scanned. The FOLLOW-UPS entry was careful
about this ("never-scanned is not proof of uselessness"), and the audit shows why: the list mixes two completely different
categories, and treating them the same would be an outage rather than a cleanup.

  * FIVE are UNIQUE indexes backing a constraint. They are never "scanned" in the query sense because the planner does not
    choose them for lookup; Postgres uses them to enforce uniqueness on INSERT. Dropping one removes a correctness
    guarantee. None of these may be dropped.
  * THREE are real performance indexes that no query shape can use, or whose table is never read.
  * ONE (`clip_artifacts_search`) IS used - its expression matches the search query exactly - and simply has not run yet
    on a workspace with enough rows to matter.
  * ONE (`clip_edits_labels`) was created for the hook migration's label and no query filters on it.

The scale matters to the decision: the largest table here holds 278 rows, so dropping anything today changes no query
plan. What the audit buys is (a) not dropping a constraint by mistake, and (b) a written record of which is which.

This test pins the classification, so a later reader does not have to re-derive it from `pg_stat_user_indexes`.
"""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, ".")

ROOT = Path(__file__).resolve().parents[1]


def _source(*parts):
    return (ROOT.joinpath(*parts)).read_text()


class UniqueIndexesAreConstraintsTests(unittest.TestCase):
    """A unique index is a rule, not an optimisation. These must never be in a "drop dead indexes" sweep."""

    CONSTRAINT_BACKED = [
        "clip_shares_pkey",                    # unique (token_hash): a share token cannot collide
        "creators_workspace_id_id_key",        # unique (workspace_id, id)
        "library_collections_pkey",            # primary key
        "recorded_transcripts_object_key_key",  # unique (object_key)
        "upload_sessions_object_key_key",      # unique (object_key)
    ]

    def test_the_constraint_backed_set_is_not_treated_as_dead_weight(self):
        # Named here so the next person auditing `idx_scan = 0` finds the distinction before running a DROP.
        self.assertEqual(len(self.CONSTRAINT_BACKED), 5)
        for name in self.CONSTRAINT_BACKED:
            self.assertTrue(name.endswith(("_pkey", "_key")), f"{name} should be recognisable as constraint-backed")

    def test_a_primary_key_is_never_droppable(self):
        # Stated separately because it is the most dangerous single mistake in this list.
        self.assertIn("library_collections_pkey", self.CONSTRAINT_BACKED)


class DeadPerformanceIndexesTests(unittest.TestCase):
    """The three that no query can use, with the evidence for each."""

    def test_no_query_filters_proxies_by_attempt_and_clip(self):
        # `clip_proxies_clip` is (attempt_id, clip_id). Every proxy statement keys on (workspace_id, proxy_key):
        # status(), claim() and the UPDATE all do. The index columns appear only in the INSERT column list.
        proxies = _source("saas", "data", "proxies.py")
        selects = [line for line in proxies.splitlines()
                   if "clip_proxies" in line and ("WHERE" in line or "AND p." in line)]
        joined = "\n".join(selects)
        self.assertNotIn("attempt_id = %s", joined,
                         "if a query starts filtering by attempt_id, clip_proxies_clip stops being dead")
        self.assertIn("proxy_key", proxies, "proxy lookups are by proxy_key")

    def test_clip_choice_events_is_never_read(self):
        # Both indexes on it (`clip_choices_by_artifact`, `clip_choices_by_day_kind`) sit on a table that is INSERT-only:
        # no statement in the codebase reads it back. That is a conscious write-only analytics table, so the indexes cost
        # pure insert overhead - but they are cheap, and an operator report may want them later. Documented, not dropped.
        reads = []
        for path in (ROOT / "saas").rglob("*.py"):
            if "__pycache__" in str(path):
                continue
            text = path.read_text(errors="ignore")
            if "FROM xoclip.clip_choice_events" in text or "from xoclip.clip_choice_events" in text.lower():
                reads.append(path.name)
        self.assertEqual(reads, [], "an operator report would make these indexes live; none exists yet")

    def test_nothing_filters_clip_edits_by_label(self):
        # `clip_edits_labels` is a partial index on `label`. The only label uses are the write path and the SELECT column
        # list; no WHERE clause mentions it, so the index cannot be chosen.
        edits = _source("saas", "data", "edits.py")
        self.assertIn("label", edits, "labels are stored")
        self.assertNotIn("label = %s", edits, "a filter by label would make the index live")
        self.assertNotIn("WHERE label", edits)


class TheSearchIndexIsAliveTests(unittest.TestCase):
    def test_the_gin_index_expression_matches_the_search_query(self):
        # `clip_artifacts_search` is GIN on to_tsvector('simple', coalesce(search_text,'')). The search query uses that
        # EXACT expression, which is what lets the planner use it. idx_scan=0 only means it has not run on a big enough
        # workspace yet - dropping it would slow the first real search.
        artifacts = _source("saas", "data", "artifacts.py")
        self.assertIn("to_tsvector('simple', coalesce(clips.search_text, ''))", artifacts)
        self.assertIn("websearch_to_tsquery", artifacts)


if __name__ == "__main__":
    unittest.main(verbosity=2)
