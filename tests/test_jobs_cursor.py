"""The jobs page states whether more rows exist.

The client guessed `next_cursor` from `rows.length == pageSize`, which reports a cursor on a final page that happens to
be full and costs a pointless empty request when a page is exactly full. The server knows: it can ask for one more row
than it returns.
"""
import sys
import unittest

sys.path.insert(0, ".")

from saas.api.jobs import RECENT_JOBS_LIMIT, page_bounds


class PageBoundsTests(unittest.TestCase):
    def test_a_full_page_with_more_rows_reports_a_cursor(self):
        # Ask for limit+1; getting limit+1 back proves there is a next page.
        limit, cursor = page_bounds(RECENT_JOBS_LIMIT + 1, RECENT_JOBS_LIMIT)
        self.assertEqual(limit, RECENT_JOBS_LIMIT + 1, "the query must over-fetch by exactly one")
        self.assertTrue(cursor, "more rows exist, so a cursor must be reported")

    def test_a_full_page_that_is_the_end_reports_no_cursor(self):
        limit, cursor = page_bounds(RECENT_JOBS_LIMIT, RECENT_JOBS_LIMIT)
        self.assertEqual(limit, RECENT_JOBS_LIMIT + 1)
        self.assertFalse(cursor, "the page is full but it is the last one, so there is nothing more")

    def test_a_short_page_reports_no_cursor(self):
        _, cursor = page_bounds(3, RECENT_JOBS_LIMIT)
        self.assertFalse(cursor)

    def test_an_empty_page_reports_no_cursor(self):
        _, cursor = page_bounds(0, RECENT_JOBS_LIMIT)
        self.assertFalse(cursor)


if __name__ == "__main__":
    unittest.main(verbosity=2)
