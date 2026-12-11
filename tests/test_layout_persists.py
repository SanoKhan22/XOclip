"""DG1.2 / DG3.2 - the layout a creator picks must survive the save.

The owner: "the layout options are not working". They are not: `_normalise_geometry` copies `crop`, `aspect`,
`resolution` and `caption_style` out of the request and silently drops everything else, and `layout` was never in
that list.

So Apply sent `layout: "crop"`, the API answered **201 Created**, the row was stored WITHOUT the layout, and the next
read handed back the default. The UI had every reason to report "Layout saved." - and the creator's file was
unchanged. A write that discards a field and reports success is worse than a refusal, because nothing anywhere says
the edit was lost.

A silently dropped field is the same class of defect as the dropped `dimensions` column in G4.1: the write looks
successful and the value is not there.
"""
import sys
import unittest

sys.path.insert(0, ".")

from saas.api.edl import EdlDocument, EdlError


def document(geometry):
    return {"schema_version": 1,
            "segments": [{"source_start_us": 0, "source_end_us": 5_000_000, "output_start_us": 0}],
            "captions": {"hidden": [], "text": {}},
            "geometry": geometry,
            "audio": {}, "overlay": None}


class LayoutSurvivesValidationTests(unittest.TestCase):
    def test_the_layout_is_kept(self):
        out = EdlDocument.validate(document({"layout": "crop"}))
        self.assertEqual(out["geometry"].get("layout"), "crop",
                         "the chosen layout was dropped, so Apply saved nothing")

    def test_every_layout_the_renderer_draws_is_accepted(self):
        from studio.render import LAYOUTS

        for name in LAYOUTS:
            out = EdlDocument.validate(document({"layout": name}))
            self.assertEqual(out["geometry"]["layout"], name)

    def test_an_unknown_layout_is_refused_rather_than_dropped(self):
        # Refusing names the field. Dropping it leaves the creator looking at a preview that never changes.
        with self.assertRaises(EdlError) as caught:
            EdlDocument.validate(document({"layout": "magnet"}))
        self.assertIn("layout", str(caught.exception).lower())

    def test_the_other_geometry_survives_alongside_it(self):
        # The regression that matters: adding one field must not shadow the others.
        out = EdlDocument.validate(document({"layout": "zoom", "aspect": "1:1", "resolution": "720p",
                                             "caption_style": "bounce"}))
        self.assertEqual(out["geometry"]["layout"], "zoom")
        self.assertEqual(out["geometry"]["aspect"], "1:1")
        self.assertEqual(out["geometry"]["resolution"], "720p")
        self.assertEqual(out["geometry"]["caption_style"], "bounce")

    def test_the_layout_reaches_the_render_plan(self):
        # Stored is not enough: `plan_export` reads `geometry.layout`, and a plan that ignored it would render the
        # default while the row said otherwise.
        from saas.workers.export import plan_export

        plan = plan_export(EdlDocument.validate(document({"layout": "gameplay"})), [])
        self.assertEqual(plan.layout, "gameplay")


if __name__ == "__main__":
    unittest.main(verbosity=2)
