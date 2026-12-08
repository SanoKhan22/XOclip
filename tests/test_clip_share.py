"""G2.1: sharing a clip issues a token that can expire and be revoked.

The security property that matters is what a database leak buys. Storing the token itself would mean a leaked row is
a working link to someone's video, so only a hash is stored and the plaintext is returned exactly once at creation.

Expiry and revocation are separate: expiry bounds an old link automatically, revocation kills one deliberately. A
revoked token must fail even before it expires, or "revoke" would be advisory.
"""
import sys
import unittest
from datetime import datetime, timedelta, timezone

sys.path.insert(0, ".")

from saas.api.share import issue, redeem, revoke, token_hash, DEFAULT_DAYS, MAX_DAYS


class IssueTests(unittest.TestCase):
    def test_a_token_is_returned_once_and_only_its_hash_is_stored(self):
        record, plaintext = issue("ws", "job", "clip01", now=datetime(2026, 12, 8, tzinfo=timezone.utc))
        self.assertTrue(plaintext)
        self.assertNotIn(plaintext, str(record), "the plaintext must never be part of what is stored")
        self.assertEqual(record["token_hash"], token_hash(plaintext))

    def test_two_clips_get_different_tokens(self):
        _, first = issue("ws", "job", "clip01")
        _, second = issue("ws", "job", "clip02")
        self.assertNotEqual(first, second)

    def test_expiry_defaults_and_is_bounded(self):
        record, _ = issue("ws", "job", "clip01", now=datetime(2026, 12, 8, tzinfo=timezone.utc))
        self.assertEqual(record["expires_at"], datetime(2026, 12, 8, tzinfo=timezone.utc) + timedelta(days=DEFAULT_DAYS))
        with self.assertRaises(ValueError):
            issue("ws", "job", "clip01", days=MAX_DAYS + 1)
        with self.assertRaises(ValueError):
            issue("ws", "job", "clip01", days=0)


class RedeemTests(unittest.TestCase):
    def test_a_live_token_redeems(self):
        now = datetime(2026, 12, 8, tzinfo=timezone.utc)
        record, plaintext = issue("ws", "job", "clip01", now=now)
        self.assertEqual(redeem(record, plaintext, now=now + timedelta(hours=1)), "ok")

    def test_an_expired_token_is_refused(self):
        now = datetime(2026, 12, 8, tzinfo=timezone.utc)
        record, plaintext = issue("ws", "job", "clip01", now=now, days=1)
        self.assertEqual(redeem(record, plaintext, now=now + timedelta(days=2)), "expired")

    def test_a_revoked_token_is_refused_even_before_expiry(self):
        now = datetime(2026, 12, 8, tzinfo=timezone.utc)
        record, plaintext = issue("ws", "job", "clip01", now=now)
        record = revoke(record, now=now)
        self.assertEqual(redeem(record, plaintext, now=now + timedelta(minutes=1)), "revoked")

    def test_a_wrong_token_is_refused(self):
        record, _ = issue("ws", "job", "clip01")
        self.assertEqual(redeem(record, "not-the-token"), "invalid")

    def test_an_empty_token_is_refused_rather_than_matching_nothing(self):
        record, _ = issue("ws", "job", "clip01")
        self.assertEqual(redeem(record, "", now=datetime.now(timezone.utc)), "invalid")


if __name__ == "__main__":
    unittest.main(verbosity=2)
