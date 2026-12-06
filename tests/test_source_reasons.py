"""A source preview says why it failed in a form a client can act on.

Goals.md G1.1 asks for a "typed reason code". Today the Twitch preview raises `HTTPException` with a
human string, so the client can only show the sentence. That is enough to *read* but not to *decide*:
"connect a channel" needs a different affordance from "that video is private", and a client cannot tell
them apart by parsing prose.

What this pins down:
  * every preview failure carries a stable machine code beside the human message;
  * the codes are a closed set, so a client can switch on them exhaustively;
  * the human message is unchanged, so nothing that reads the sentence breaks;
  * codes distinguish the cases that need different actions.
"""

import sys
import unittest

sys.path.insert(0, ".")

from saas.api import source_codes
from saas.api.source_codes import SourceReason


class ReasonCodeTests(unittest.TestCase):
    def test_every_reason_has_a_stable_code(self):
        for reason in SourceReason:
            with self.subTest(reason=reason.name):
                self.assertRegex(reason.value, r"^[a-z0-9_]+$")

    def test_the_cases_that_need_different_actions_are_distinct(self):
        # Connecting a channel, choosing another video and shortening a range are three different
        # remedies, so they must not collapse into one code.
        values = {r.value for r in SourceReason}
        self.assertIn("channel_not_connected", values)
        self.assertIn("not_found", values)
        self.assertIn("wrong_channel", values)
        self.assertIn("range_exceeds_allowance", values)
        self.assertIn("malformed_url", values)

    def test_codes_are_unique(self):
        values = [r.value for r in SourceReason]
        self.assertEqual(len(values), len(set(values)))

    def test_a_reason_renders_an_envelope_the_client_can_switch_on(self):
        body = source_codes.envelope(SourceReason.channel_not_connected,
                                    "Connect a Twitch channel in Creator Setup first.")
        self.assertEqual(body["reason"], "channel_not_connected")
        self.assertEqual(body["detail"], "Connect a Twitch channel in Creator Setup first.")

    def test_the_envelope_keeps_the_plain_detail_key(self):
        # Existing clients read `detail`; the typed key is additive, never a replacement.
        body = source_codes.envelope(SourceReason.not_found, "Twitch video not found.")
        self.assertIn("detail", body)

    def test_an_unknown_reason_cannot_be_constructed(self):
        with self.assertRaises(ValueError):
            SourceReason("no_such_reason")


class ReasonErrorTests(unittest.TestCase):
    """The API raises one exception type that carries both halves."""

    def test_the_error_carries_code_status_and_message(self):
        error = source_codes.SourceError(SourceReason.malformed_url, "Paste a Twitch recorded video URL.")
        self.assertEqual(error.status_code, 422)
        self.assertEqual(error.reason, SourceReason.malformed_url)
        self.assertEqual(error.body()["reason"], "malformed_url")

    def test_each_reason_maps_to_a_sensible_status(self):
        expected = {
            SourceReason.channel_not_connected: 409,
            SourceReason.not_found: 404,
            SourceReason.malformed_url: 422,
            SourceReason.wrong_channel: 422,
            SourceReason.no_duration: 422,
            SourceReason.invalid_range: 422,
            SourceReason.range_exceeds_allowance: 429,
            SourceReason.provider_unavailable: 503,
            SourceReason.not_configured: 503,
        }
        for reason, status in expected.items():
            with self.subTest(reason=reason.name):
                error = source_codes.SourceError(reason, "message")
                self.assertEqual(error.status_code, status)

    def test_a_range_over_allowance_is_a_rate_limit_not_a_validation_error(self):
        # 429 and 422 prompt different client behaviour: wait and retry versus fix the request.
        error = source_codes.SourceError(SourceReason.range_exceeds_allowance, "too long")
        self.assertNotEqual(error.status_code, 422)


if __name__ == "__main__":
    unittest.main(verbosity=2)
