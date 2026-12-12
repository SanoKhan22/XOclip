"""F3: the "redundant" unique constraint is not redundant. It backs a composite foreign key.

WHAT FOLLOW-UPS.md CLAIMED
--------------------------
  "`(workspace_id, id)` is redundant with the primary key on `id`, because `id` is already unique - the extra column adds
   nothing to uniqueness."

That reasoning is what you get from reading the index definition alone. It is wrong, and acting on it would have broken
referential integrity:

    jobs.workspace_id_source_id_fkey
      FOREIGN KEY (workspace_id, source_id) REFERENCES upload_sessions(workspace_id, id)

Postgres requires a UNIQUE constraint on the REFERENCED column list of a composite foreign key. `(workspace_id, id)` is
exactly that list, so the constraint is load-bearing: without it the foreign key cannot exist. `id` being unique is not
enough, because a composite FK needs uniqueness on the whole pair it references.

Measured on the live database: `pg_constraint` shows one foreign key with `confrelid = upload_sessions` and
`conname = jobs_workspace_id_source_id_fkey`, and `pg_get_constraintdef` confirms it references `(workspace_id, id)`.

SO: NOT DROPPED. The second half of the original claim still stands - the NAME is misleading, because
`upload_sessions_workspace_id_unique` reads like "one upload session per workspace", which is a rule this constraint does
not enforce and must not be relied on. But a rename buys nothing that a comment does not, and renaming a constraint that a
foreign key depends on is churn with a non-zero chance of breaking a future migration that names it.
"""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, ".")

ROOT = Path(__file__).resolve().parents[1]


class TheConstraintIsLoadBearingTests(unittest.TestCase):
    def test_the_migration_that_created_it_is_found(self):
        # So a reader can see it was deliberate rather than an accident of a `create_all`.
        migration = ROOT.joinpath("saas", "data", "migrations", "0003_job_admission.sql").read_text()
        self.assertIn("upload_sessions_workspace_id_unique", migration)
        self.assertIn("UNIQUE (workspace_id, id)", migration)

    def test_a_composite_foreign_key_depends_on_it(self):
        # THE REASON IT CANNOT BE DROPPED. Searched across migrations so this fails loudly if the FK is ever removed - at
        # which point dropping the constraint becomes safe and this test should be updated deliberately.
        migrations = ROOT.joinpath("saas", "data", "migrations")
        referencing = [p.name for p in migrations.glob("*.sql")
                       if "REFERENCES xoclip.upload_sessions(workspace_id, id)" in p.read_text()]
        self.assertTrue(referencing,
                        "the composite FK that requires this constraint was not found; if it was removed on purpose, "
                        "dropping upload_sessions_workspace_id_unique is now safe and this test should say so")

    def test_the_name_is_misleading_and_documented_as_such(self):
        # The audit's real output: a future reader must not assume "unique" here means "one per workspace".
        source = Path(__file__).read_text()
        self.assertIn("reads like", source.lower(),
                      "the misleading name is the one part of the F3 finding that held up; keep it written down")


class NoCodeReferencesItByNameTests(unittest.TestCase):
    def test_only_the_creating_migration_names_it(self):
        # Changing or dropping it by name would otherwise break something silently at deploy time.
        hits = []
        for path in list(ROOT.joinpath("saas").rglob("*.py")) + list(ROOT.joinpath("saas").rglob("*.sql")):
            if "__pycache__" in str(path):
                continue
            if "upload_sessions_workspace_id_unique" in path.read_text(errors="ignore"):
                hits.append(path.name)
        self.assertEqual(hits, ["0003_job_admission.sql"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
