"""The dashboard learns its limits from the server instead of carrying a copy.

Today `hosted-dashboard.tsx` holds a hardcoded `limits` object including `min_source_seconds: 45`. The server
reads that value from settings. Nothing keeps the two in agreement, so raising the server's minimum silently
leaves the dashboard accepting sources the server will reject — the creator sees a failed submission with no
way to know the rule they broke.

Goals.md G0.3. What this pins down:
  * the bootstrap snapshot carries the limits that gate useful rendering, so the shell does not have to guess;
  * an exempt workspace is told its own limits, not the general ones;
  * the payload stays small — these are a handful of scalars, not a catalog;
  * a limit that is unset on the server is reported as absent rather than as a made-up number.
"""

import sys
import unittest
from uuid import uuid4

sys.path.insert(0, ".")

from saas.api import bootstrap as bootstrap_module
from saas.api.bootstrap import Bootstrap, BootstrapLimits
from saas.api.uploads import PART_SIZE


class LimitShapeTests(unittest.TestCase):
    def test_limits_carry_what_the_shell_needs_to_gate_input(self):
        limits = BootstrapLimits(min_source_seconds=45, max_active_jobs=3, upload_part_mb=16)
        self.assertEqual(limits.min_source_seconds, 45)
        self.assertEqual(limits.max_active_jobs, 3)
        self.assertEqual(limits.upload_part_mb, 16)

    def test_an_unset_daily_cap_is_absent_not_zero(self):
        # A zero would read as "you may not submit anything", which is the opposite of "no cap".
        limits = BootstrapLimits(min_source_seconds=45, max_active_jobs=3, upload_part_mb=16)
        self.assertIsNone(limits.max_daily_jobs)
        self.assertIsNone(limits.max_daily_source_seconds)

    def test_the_payload_stays_small(self):
        limits = BootstrapLimits(min_source_seconds=45, max_active_jobs=3, upload_part_mb=16)
        payload = limits.model_dump()
        self.assertLess(len(payload), 12, "limits are scalars, not a catalog")
        self.assertLess(len(str(payload)), 400)

    def test_the_bootstrap_model_can_carry_limits(self):
        data = Bootstrap(limits=BootstrapLimits(min_source_seconds=45, max_active_jobs=3, upload_part_mb=16))
        self.assertIsNotNone(data.limits)

    def test_limits_are_optional_so_an_older_client_still_parses(self):
        self.assertIsNone(Bootstrap().limits)


class LimitWiringTests(unittest.TestCase):
    """The endpoint fills the limits from live settings, not from the module's copy."""

    def test_settings_flow_into_the_response(self):
        from types import SimpleNamespace
        settings = SimpleNamespace(min_source_seconds=61, max_active_jobs_per_workspace=5,
                                   max_daily_jobs_per_workspace=None, max_daily_source_seconds=None)
        limits = bootstrap_module.limits_from(settings, exempt=False)
        self.assertEqual(limits.min_source_seconds, 61)
        self.assertEqual(limits.max_active_jobs, 5)
        # The part size is the uploader's own constant, so the served value must be that constant and not a
        # second copy that can drift away from it.
        self.assertEqual(limits.upload_part_mb, PART_SIZE // (1024 * 1024))

    def test_an_exempt_workspace_is_told_it_has_no_daily_cap(self):
        from types import SimpleNamespace
        settings = SimpleNamespace(min_source_seconds=45, max_active_jobs_per_workspace=3,
                                   max_daily_jobs_per_workspace=3, max_daily_source_seconds=1200)
        capped = bootstrap_module.limits_from(settings, exempt=False)
        self.assertEqual(capped.max_daily_jobs, 3)
        self.assertEqual(capped.max_daily_source_seconds, 1200)
        exempt = bootstrap_module.limits_from(settings, exempt=True)
        # The exemption is served, not left for the client to infer from a separate flag.
        self.assertIsNone(exempt.max_daily_jobs)
        self.assertIsNone(exempt.max_daily_source_seconds)


if __name__ == "__main__":
    unittest.main(verbosity=2)
