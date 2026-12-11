"""DG3.1 - the fallback source's window must describe the FALLBACK's own clock.

`/proxy` has two answers:

  * `kind: "proxy"` - the clip window re-encoded, so t=0 is `start_us`. Reporting the clip window is correct.
  * `kind: "source"` - the ORIGINAL upload, standing in while the proxy builds. That file starts at t=0 of the source.

Both branches reported `start_us`/`end_us` as the CLIP's window. The client trusts that field to map its timeline
(`coverage`), so while a proxy was building, the editor believed a full-source video began at the clip's start.

The visible result: the preview played the wrong part of the video, captions were drawn over the wrong speech, and a
word click sought to a source second that the element interpreted as a proxy second. It looks like "captions stacked
over burned-in video" because the picture and the captions are describing different moments.

For a clip at 00:10-00:40 the fallback must report `start_us: 0` and the FULL source length, because that is genuinely
what it is covering.
"""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, ".")

SOURCE = (Path(__file__).resolve().parents[1] / "saas/api/proxy.py").read_text()


class FallbackWindowTests(unittest.TestCase):
    def test_the_source_branch_does_not_claim_the_clip_window(self):
        at = SOURCE.index('"kind": "source"')
        block = SOURCE[at:at + 220]
        self.assertNotIn('"start_us": start_us', block,
                         "the fallback is the whole source, so its window cannot start at the clip's start")

    def test_the_source_branch_reports_the_whole_source(self):
        at = SOURCE.index('"kind": "source"')
        block = SOURCE[at:at + 260]
        self.assertIn('"start_us": 0', block,
                      "a full-source file starts at zero; saying otherwise misplaces every seek and every caption")

    def test_the_proxy_branch_still_reports_the_clip_window(self):
        # The ready proxy is encoded FROM the clip window, so this one must keep start_us.
        at = SOURCE.index('"kind": "proxy"')
        block = SOURCE[at:at + 220]
        self.assertIn('"start_us": start_us', block,
                      "the encoded proxy begins at the clip's start and the client relies on that")


if __name__ == "__main__":
    unittest.main(verbosity=2)
