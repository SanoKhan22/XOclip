"""CI must apply EVERY migration, or it verifies a schema that cannot exist.

This criterion (Goals.md C1.3) has now been broken twice. First `0022_clip_dimensions.sql` was absent from the CI list and was
added by hand. Then a hand-maintained list drifted again: `0026` through `0032` were never applied while `0035`-`0037` were,
so the suite proved a schema in which the later migrations run against tables the earlier ones should have changed.

A hand-written list of file names will always drift. The workflow now globs the directory, and this test fails if anyone
replaces the glob with a list again.
"""
import re
import unittest
from pathlib import Path

CI = Path(".github/workflows/ci.yml")
MIGRATIONS = sorted(Path("saas/data/migrations").glob("*.sql"))


class CiMigrationCoverageTests(unittest.TestCase):
    def setUp(self):
        self.text = CI.read_text(encoding="utf-8")

    def test_the_workflow_discovers_migrations_rather_than_listing_them(self):
        self.assertIn("for f in saas/data/migrations/*.sql", self.text,
                      "a hand-maintained list drifts; the workflow must glob the directory")

    def test_only_the_seed_migrations_may_be_named(self):
        # The upgrade path MUST name the first three: it inserts fixture rows between them to prove each later migration is
        # additive on a populated database. Any OTHER named file is the hand-written list creeping back, which is what let
        # 0026-0032 go unapplied.
        named = re.findall(r"saas/data/migrations/(\d{4}_[a-z_]+\.sql)", self.text)
        allowed = {"0001_identity.sql", "0002_upload_sessions.sql", "0003_job_admission.sql"}
        self.assertEqual(set(named) - allowed, set(),
                         f"list the migrations again and CI will drift: {sorted(set(named) - allowed)[:3]}")

    def test_both_paths_discover_the_directory(self):
        self.assertIn("for f in saas/data/migrations/*.sql", self.text, "clean path")
        self.assertIn("for migration in saas/data/migrations/0*.sql", self.text, "upgrade path")

    def test_every_migration_exists_and_is_numbered(self):
        self.assertGreater(len(MIGRATIONS), 30, "the migration directory looks truncated")
        numbers = [int(path.name[:4]) for path in MIGRATIONS]
        self.assertEqual(numbers, sorted(numbers), "the migrations are not in numeric order")
        self.assertEqual(len(set(numbers)), len(numbers), "two migrations share a number")

    def test_there_are_no_gaps_in_the_sequence(self):
        # A gap is not proof of a bug, but an unexplained one is worth failing on: either a migration was deleted after being
        # applied somewhere, or one never made it into the repository.
        numbers = {int(path.name[:4]) for path in MIGRATIONS}
        missing = sorted(set(range(1, max(numbers) + 1)) - numbers)
        self.assertEqual(missing, [], f"migration numbers are missing: {missing}")
