"""G4.3 — the transcript bake-off, and the honesty rules it is built on.

The goal's sharpest instruction here: *"where a model is not installable in this environment, the harness must run and report
'unavailable' per engine rather than silently reporting zeros."*

That is not a nicety. A benchmark column of `0.00` reads as "this engine made no errors". A column of `unavailable` with the
import error beside it says what actually happened. Everything in this file guards that distinction, because a bake-off that
flatters a missing engine is worse than no bake-off.

`tests/asr_bakeoff.py` computes; this checks it.
"""
import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, ".")
sys.path.insert(0, "tests")

import asr_bakeoff as bakeoff  # noqa: E402
from studio import fetch_model  # noqa: E402


def word(text, start, end):
    return {"w": text, "s": start, "e": end}


class NormalisationTests(unittest.TestCase):
    """C3.1 — "normalise Unicode, timestamps, language and coverage"."""

    def test_case_and_punctuation_are_not_errors(self):
        self.assertEqual(bakeoff.normalise_word("Octopus,"), bakeoff.normalise_word("octopus"))

    def test_a_curly_apostrophe_is_the_same_word(self):
        self.assertEqual(bakeoff.normalise_word("don\u2019t"), bakeoff.normalise_word("don't"))

    def test_an_apostrophe_is_not_folded_away(self):
        # "dont" and "don't" are different words in a timestamped transcript; folding them hides a real error.
        self.assertNotEqual(bakeoff.normalise_word("dont"), bakeoff.normalise_word("don't"))

    def test_unicode_forms_are_normalised(self):
        # NFKC: a full-width digit and a ligature are the same character as their plain forms.
        self.assertEqual(bakeoff.normalise_word("\uff41\uff42\uff43"), "abc")
        self.assertEqual(bakeoff.normalise_word("\ufb01ne"), "fine")


class AlignmentTests(unittest.TestCase):
    """C3.1 — WER and timestamp error come from an alignment, not from comparing positions."""

    def test_a_perfect_transcript_scores_zero(self):
        reference = [word("a", 0, 1), word("b", 1, 2)]
        self.assertEqual(bakeoff.wer(reference, reference), 0.0)

    def test_one_wrong_word_in_ten_is_ten_percent(self):
        reference = [word(f"w{i}", i, i + 1) for i in range(10)]
        hypothesis = list(reference)
        hypothesis[4] = word("wrong", 4, 5)
        self.assertAlmostEqual(bakeoff.wer(reference, hypothesis), 0.1)

    def test_an_insertion_does_not_shift_every_later_word_into_an_error(self):
        # Position-by-position comparison would count every word after the insertion as wrong and report ~50%.
        reference = [word(f"w{i}", i, i + 1) for i in range(10)]
        hypothesis = reference[:5] + [word("extra", 5, 6)] + reference[5:]
        self.assertAlmostEqual(bakeoff.wer(reference, hypothesis), 0.1)

    def test_a_dropped_word_is_counted(self):
        reference = [word(f"w{i}", i, i + 1) for i in range(10)]
        self.assertAlmostEqual(bakeoff.wer(reference, reference[:5] + reference[6:]), 0.1)

    def test_an_empty_reference_has_no_error_rate(self):
        # None, not 0.0: a rate over no words is undefined, and 0.0 would read as a perfect score.
        self.assertIsNone(bakeoff.wer([], [word("a", 0, 1)]))

    def test_timestamp_error_is_measured_on_matched_words_only(self):
        reference = [word("a", 1.0, 2.0), word("b", 5.0, 6.0)]
        hypothesis = [word("a", 1.5, 2.0), word("b", 5.2, 6.0)]
        aligned = bakeoff.align(reference, hypothesis)
        self.assertEqual(sorted(aligned["timestampErrorsMs"]), [200, 500])

    def test_dropout_counts_words_never_produced(self):
        reference = [word("a", 0, 1), word("b", 1, 2), word("c", 2, 3)]
        self.assertEqual(bakeoff.align(reference, [word("a", 0, 1)])["dropped"], 2)

    def test_malformed_words_are_skipped_not_counted(self):
        # A negative start or an inverted range is malformed, not merely wrong; counting it would corrupt the metric.
        rows = [word("ok", 0, 1), {"w": "bad", "s": -1, "e": 1}, {"w": "bad", "s": 5, "e": 2},
                {"w": 3, "s": 0, "e": 1}, "nonsense"]
        self.assertEqual(len(bakeoff.words_of(rows)), 1)

    def test_a_median_of_nothing_is_none_not_zero(self):
        self.assertIsNone(bakeoff.median([]))
        self.assertEqual(bakeoff.median([3]), 3.0)
        self.assertEqual(bakeoff.median([1, 2, 3, 4]), 2.5)


class AvailabilityTests(unittest.TestCase):
    """C3.1 — a missing engine is reported, never scored."""

    def test_an_installed_module_is_available(self):
        present, reason = bakeoff.availability(bakeoff.Engine("x", "json", "the json module, which always exists"))
        self.assertTrue(present)
        self.assertEqual(reason, "imported")

    def test_a_missing_module_is_unavailable_with_its_reason(self):
        present, reason = bakeoff.availability(bakeoff.Engine("x", "definitely_not_installed_xyz", ""))
        self.assertFalse(present)
        self.assertIn("not installed", reason)

    def test_an_unavailable_engine_is_not_scored(self):
        # The core rule: no numbers at all, so nothing can be read as a good score.
        result = bakeoff.measure(bakeoff.Engine("ghost", "definitely_not_installed_xyz", ""),
                                 {"audio": Path("x.wav"), "reference": []})
        self.assertEqual(result["status"], bakeoff.UNAVAILABLE)
        for key in ("wer", "timestampErrorMs", "dropout", "runtimeSeconds", "realtimeFactor"):
            self.assertNotIn(key, result, f"{key} must not exist for an engine that never ran")

    def test_the_incumbent_is_declared(self):
        names = [e.name for e in bakeoff.ENGINES]
        self.assertEqual(names[0], "sherpa-parakeet", "the incumbent comes first so the table reads current-then-challenger")

    def test_both_challengers_are_declared(self):
        names = ["faster-whisper", "qwen3-asr"]
        self.assertEqual([e.name for e in bakeoff.ENGINES if e.name in names], names)


class FixtureTests(unittest.TestCase):
    """C3.1 — every case the goal names is reported, present or not."""

    def test_every_named_case_appears_in_the_report(self):
        # A table that silently omits "multilingual" reads as if it passed.
        result = bakeoff.run()
        for case in ("english-speech", "multilingual", "noisy", "multi-speaker", "silent", "long-vod"):
            self.assertIn(case, result["cases"])

    def test_a_missing_fixture_says_so_rather_than_reporting_a_pass(self):
        result = bakeoff.run({"noisy": None})
        self.assertEqual(result["cases"]["noisy"]["status"], "no fixture")
        self.assertIn("needs audio.wav", result["cases"]["noisy"]["reason"])

    def test_the_report_states_its_own_limitation(self):
        # Someone deciding whether to replace an engine reads this table; it must not let them read absence as quality.
        result = bakeoff.run()
        self.assertIn("not evidence about its quality", result["environment"]["limitation"])

    def test_a_fixture_needs_both_audio_and_reference(self):
        # A directory with neither is not a fixture; a real one has both.
        planks = bakeoff.FIXTURES / "english-speech"
        self.assertIsNotNone(bakeoff.load_fixture(planks))
        self.assertIsNone(bakeoff.load_fixture(bakeoff.FIXTURES / "not-a-case"), "an absent case is absent, not empty")

    def test_a_fixture_without_its_reference_is_not_a_fixture(self):
        import tempfile
        empty = Path(tempfile.mkdtemp())
        (empty / "audio.wav").write_bytes(b"RIFF")
        self.assertIsNone(bakeoff.load_fixture(empty), "audio alone cannot be scored")

    def test_the_shipped_fixtures_are_synthesised_and_say_so(self):
        # They now measure something real, so the round-3 assertion that the reference was empty no longer holds. What must
        # survive is the caveat: a number from synthetic speech is not a number from a recording.
        self.assertGreater(len(bakeoff.load_fixture(bakeoff.FIXTURES / "english-speech")["reference"]), 0)
        readme = (bakeoff.FIXTURES / "README.md").read_text(encoding="utf-8")
        self.assertIn("synthesised", readme)


class ModelPinningTests(unittest.TestCase):
    """C3.2 — "place model assets behind version and checksum"."""

    def test_a_checksum_is_pinned(self):
        self.assertEqual(len(fetch_model.MODEL_SHA256), 64)
        self.assertTrue(all(c in "0123456789abcdef" for c in fetch_model.MODEL_SHA256))

    def test_the_size_is_pinned_beside_it(self):
        self.assertGreater(fetch_model.MODEL_BYTES, 400_000_000)

    def test_a_replaced_archive_is_refused(self):
        import tempfile
        path = Path(tempfile.mkdtemp()) / "wrong.tar.bz2"
        path.write_bytes(b"not the model")
        with self.assertRaises(OSError) as caught:
            fetch_model.verify(path)
        self.assertIn("checksum", str(caught.exception))
        # Both digests are named, because the useful question is "what did I actually get".
        self.assertIn(fetch_model.MODEL_SHA256[:16], str(caught.exception))

    def test_the_download_is_verified_before_it_is_unpacked(self):
        # Both ends of the ordering matter, and only checking one of them is why the first version of this test passed a
        # mutation that moved the check to before the download - where it would hash a file that does not exist yet.
        source = Path("studio/fetch_model.py").read_text(encoding="utf-8")
        download = source.index("urlretrieve(")
        verify = source.index("verify(tmp)")
        unpack = source.index("tarfile.open")
        self.assertLess(download, verify, "the file must exist before it is hashed")
        self.assertLess(verify, unpack, "unpacking first would put unverified files on disk")

    def test_a_model_without_a_provenance_record_is_not_trusted(self):
        # Files put there by a hand copy cannot claim to have been checksum-checked.
        source = Path("studio/fetch_model.py").read_text(encoding="utf-8")
        self.assertIn("SOURCE.json", source)
        self.assertIn('get("sha256") == MODEL_SHA256', source)

    def test_the_record_is_written_before_the_model_is_moved_into_place(self):
        # So a crash between the two cannot leave verified files with no record of what verified them.
        source = Path("studio/fetch_model.py").read_text(encoding="utf-8")
        self.assertLess(source.index('(got / "SOURCE.json").write_text'),
                        source.index("got.rename(config.ASR_MODEL_DIR)"))


if __name__ == "__main__":
    unittest.main()


class ScorecardTests(unittest.TestCase):
    """The G4 deliverable's cost/quality scorecard.

    The rule it must keep: every number is measured or marked unavailable, and nothing is estimated. A scorecard is read by
    someone choosing what to spend money on, so a made-up price is worse than a blank - it is a number they would act on.
    """

    def setUp(self):
        sys.path.insert(0, "tests")
        import scorecard
        self.card = scorecard

    def good(self, **overrides):
        base = {"engine": "good", "status": "measured", "wer": 0.04, "timestampErrorMs": 18,
                "dropout": 0.01, "realtimeFactor": 3.0, "peakMemoryMiB": 900, "costPerMinute": 0.0}
        base.update(overrides)
        return base

    def test_a_strong_engine_scores_high(self):
        self.assertGreater(self.card.row(self.good())["score"], 0.8)

    def test_a_weak_engine_scores_low(self):
        weak = self.good(wer=0.35, timestampErrorMs=300, dropout=0.40, realtimeFactor=0.2)
        self.assertLess(self.card.row(weak)["score"], 0.3)

    def test_a_better_engine_scores_higher_than_a_worse_one(self):
        self.assertGreater(self.card.row(self.good())["score"],
                           self.card.row(self.good(wer=0.20, timestampErrorMs=90))["score"])

    def test_an_unavailable_engine_is_not_scored(self):
        # Giving it 0.0 would rank it last as if it had been tested and failed. The truth is that it was never tested, and
        # "install it" is a different instruction from "don't use it".
        result = self.card.row({"engine": "gone", "status": bakeoff.UNAVAILABLE, "reason": "not installed"})
        self.assertIsNone(result["score"])
        self.assertEqual(result["status"], bakeoff.UNAVAILABLE)
        self.assertIn("not installed", result["reason"])

    def test_an_unscorable_measurement_says_why(self):
        # The shipped fixture has an empty reference, so no error rate can be computed. That is not a perfect score.
        result = self.card.row(self.good(wer=None, timestampErrorMs=None, dropout=None))
        self.assertIsNone(result["score"])
        self.assertIn("word error rate was not measured", result["reason"])

    def test_an_engine_cannot_be_ranked_on_speed_alone(self):
        # The flaw this caught: with accuracy unknown but throughput known, re-weighting over "what was measured" gave a
        # 0.75 score - recommending a fast engine that might be transcribing nonsense. Accuracy is required to rank quality.
        fast_but_unknown = self.card.row(self.good(wer=None, timestampErrorMs=None, dropout=None, realtimeFactor=9.0))
        self.assertIsNone(fast_but_unknown["score"])
        self.assertIn("cannot be ranked", fast_but_unknown["reason"])

    def test_a_missing_metric_does_not_count_as_zero(self):
        # The same mistake the rubric avoids elsewhere: re-weight over what WAS measured rather than averaging in a zero.
        full = self.card.row(self.good())
        partial = self.card.row(self.good(timestampErrorMs=None, dropout=None))
        self.assertIsNotNone(partial["score"])
        self.assertEqual(partial["parts"]["timing"], None)
        self.assertGreater(partial["score"], 0.0)
        self.assertNotEqual(partial["score"], full["score"])

    def test_local_cost_is_labelled_not_priced(self):
        # A 0.00 in a money column reads as "free", which is wrong: a local engine costs GPU time already paid for.
        self.assertEqual(self.card.row(self.good())["costPerMinute"], "local")

    def test_no_hosted_price_is_invented(self):
        # A price remembered from a blog post would be worse than the word "unknown".
        import inspect
        source = inspect.getsource(self.card)
        self.assertNotRegex(source, r"0\.\d+\s*#.*per minute")
        self.assertNotIn("$0.", source)

    def test_the_weights_are_named_and_explicit(self):
        # The reason two engines swap places should be visible to whoever disagrees with the ranking.
        self.assertEqual(set(self.card.WEIGHTS), {"accuracy", "timing", "coverage", "speed"})
        self.assertAlmostEqual(sum(self.card.WEIGHTS.values()), 1.0)

    def test_the_card_says_what_its_ranking_means(self):
        card = self.card.build()
        self.assertIn("nothing about the ones that were not", card["ranking_basis"])

    def test_unavailable_rows_are_kept_visible(self):
        # Sorting must not push a missing engine out of sight; it stays under the scored ones.
        card = self.card.build()
        rows = card["cases"]["english-speech"]["rows"]
        self.assertEqual(len(rows), 3)
        self.assertTrue(all(r["score"] is None for r in rows))


class LiveGateTests(unittest.TestCase):
    """The G4 live gate.

    It exists mainly to REFUSE: the gate needs a challenger engine, an approved cohort, real blinded preference and a nominated
    budget, none of which this environment has. A harness that reported a pass on the two things it can measure would be the
    technicality the goal forbids, so the tests here are largely about the refusal.
    """

    def setUp(self):
        sys.path.insert(0, "tests")
        import live_gate
        self.gate = live_gate

    def test_it_does_not_pass_without_a_cohort(self):
        result = self.gate.evaluate(["sherpa-parakeet"], cohort=0, budget=None)
        self.assertFalse(result.passed)

    def test_it_does_not_pass_even_fully_provisioned_without_a_real_run(self):
        # The important one: satisfying every PREREQUISITE still does not equal running the gate.
        result = self.gate.evaluate(["sherpa-parakeet", "faster-whisper"], cohort=20, budget=50)
        self.assertFalse(result.passed)
        self.assertIn("has not happened", result.reason)

    def test_it_names_each_missing_prerequisite(self):
        # "The gate did not run" and "the gate failed" are different facts; a single false collapses them.
        blockers = self.gate.check_prerequisites(["sherpa-parakeet"], cohort=0, budget=None)
        missing = {b["missing"] for b in blockers}
        self.assertEqual(missing, {"a challenger engine", "an approved cohort", "a nominated budget"})

    def test_a_single_engine_is_not_a_comparison(self):
        self.assertTrue(self.gate.check_prerequisites(["only-one"], cohort=5, budget=10))

    def test_it_reports_what_it_could_not_capture(self):
        result = self.gate.evaluate([])
        unavailable = {item["requirement"] for item in result.blocked if "requirement" in item}
        self.assertIn("blindedPreference", unavailable)
        self.assertIn("budgetComparison", unavailable)

    def test_first_clip_time_is_measured_or_none(self):
        # None, not 0: a zero reads as instantaneous.
        self.assertIsNone(self.gate.first_clip_time_ms([]))
        self.assertIsNone(self.gate.first_clip_time_ms([{"created_at": None}]))
        self.assertEqual(self.gate.first_clip_time_ms([{"created_at": 1.5}]), 1500)

    def test_a_rationale_without_a_version_is_not_verifiable(self):
        # The gate says "verify the persisted rationale". Without a version nobody can say which rubric produced it, so a
        # change in quality cannot be attributed to anything.
        detail = {"clips": [{"breakdown": "complete", "dimensions": {"hook": {"score": 8}}}]}
        self.assertFalse(self.gate.rationale_present(detail)["ok"])
        self.assertIn("cannot be attributed", self.gate.rationale_present(detail)["reason"])

    def test_a_versioned_rationale_passes_that_check(self):
        detail = {"clips": [{"breakdown": "complete", "dimensions": {"hook": {"score": 8}},
                             "score_version": "recorded-v5"}]}
        self.assertTrue(self.gate.rationale_present(detail)["ok"])

    def test_an_absent_breakdown_fails_that_check(self):
        detail = {"clips": [{"breakdown": "absent", "selection_prompt": "recorded-v5"}]}
        self.assertFalse(self.gate.rationale_present(detail)["ok"])

    def test_the_output_is_labelled_not_run(self):
        result = self.gate.evaluate([]).as_dict()
        self.assertFalse(result["passed"])
        self.assertIn(result["label"], ("NOT RUN", "SIMULATED"))


class FixtureHonestyTests(unittest.TestCase):
    """The fixtures now measure something. This pins what they measure and what they do not.

    A real bake-off was run on 2026-12-09: `faster-whisper` installed and its weights downloaded, `espeak-ng` used to
    synthesise speech from KNOWN text so the reference transcript is exact by construction rather than invented. The numbers
    are recorded in `tests/fixtures/asr/results.json`.

    Two things must not drift:

      * the fixtures must not start claiming to be real recordings;
      * the missing cases must stay named rather than silently absent.
    """

    def setUp(self):
        self.results = json.loads((bakeoff.FIXTURES / "results.json").read_text(encoding="utf-8"))
        self.readme = (bakeoff.FIXTURES / "README.md").read_text(encoding="utf-8")

    def test_the_caveat_is_recorded_with_the_numbers(self):
        # Numbers separated from their caveat get quoted without it.
        self.assertIn("Synthetic", self.results["caveat"])
        self.assertIn("Not evidence about real recordings", self.results["caveat"])

    def test_both_engines_were_measured(self):
        for case in ("english-speech", "multilingual"):
            for engine in ("sherpa-parakeet", "faster-whisper"):
                self.assertIn(engine, self.results["results"][case], f"{engine} missing from {case}")

    def test_the_measurements_are_real_numbers(self):
        # Not placeholder zeros: a WER of exactly 0.0 on synthetic speech would be suspicious, and 0.375 is a measurement.
        english = self.results["results"]["english-speech"]
        self.assertGreater(english["sherpa-parakeet"]["wer"], 0.0)
        self.assertGreater(english["faster-whisper"]["wer"], 0.0)

    def test_the_english_fixture_is_not_trivially_easy(self):
        # espeak output is out of distribution enough that NEITHER engine is perfect on it. Whisper is much worse, which is
        # itself the finding; the point here is only that the fixture is not a free pass.
        for engine, row in self.results["results"]["english-speech"].items():
            self.assertGreater(row.get("wer", 1.0), 0.2, engine)

    def test_a_perfect_score_is_kept_where_it_is_real(self):
        # The incumbent scores 0.000 on the noisy and long-vod cases. Pinning that keeps it visible rather than rounding a
        # genuine result away, and a future regression would show as a number moving off zero.
        self.assertEqual(self.results["results"]["long-vod"]["sherpa-parakeet"]["wer"], 0.0)
        self.assertEqual(self.results["results"]["noisy"]["sherpa-parakeet"]["wer"], 0.0)

    def test_every_case_the_goal_names_now_exists(self):
        # These were absent for several rounds. They exist now, generated from known text, so this asserts presence rather
        # than absence - and the README still says they are synthetic.
        for case in ("english-speech", "multilingual", "noisy", "multi-speaker", "silent", "long-vod"):
            self.assertIsNotNone(bakeoff.load_fixture(bakeoff.FIXTURES / case), case)

    def test_the_readme_says_the_fixtures_are_synthesised(self):
        self.assertIn("synthesised", self.readme)
        self.assertIn("Do not", self.readme.replace("do **not** stand in", "Do not stand in"))

    def test_the_silent_case_has_no_reference_words(self):
        # An empty reference makes the rate undefined, which is reported as n/a rather than as a perfect score.
        self.assertEqual(bakeoff.load_fixture(bakeoff.FIXTURES / "silent")["reference"], [])

    def test_the_measured_cases_have_reference_words(self):
        for case in ("english-speech", "multilingual"):
            self.assertGreater(len(bakeoff.load_fixture(bakeoff.FIXTURES / case)["reference"]), 0, case)


class RunnerDispatchTests(unittest.TestCase):
    """Every declared engine must run ITSELF.

    The defect this pins: `measure()` imported the incumbent unconditionally, so every row in the table was sherpa-onnx wearing
    a different name. It showed up as two engines with IDENTICAL word error and identical timestamp error - which is not a
    coincidence a benchmark should ever produce, and would have been reported as a genuine tie.
    """

    def test_each_engine_has_its_own_runner(self):
        for engine in bakeoff.ENGINES:
            self.assertIn(engine.name, bakeoff.RUNNERS, engine.name)

    def test_two_engines_do_not_share_a_runner(self):
        runners = [bakeoff.RUNNERS[e.name] for e in bakeoff.ENGINES]
        self.assertEqual(len(set(map(id, runners))), len(runners), "every engine runs different code")

    def test_an_engine_with_no_runner_is_unavailable_not_the_incumbent(self):
        # The failure mode: silently benchmarking the incumbent under another engine's name.
        ghost = bakeoff.Engine("ghost", "json", "a module with no runner")
        result = bakeoff.measure(ghost, {"audio": Path("x.wav"), "reference": []})
        self.assertEqual(result["status"], bakeoff.UNAVAILABLE)
        self.assertIn("no runner", result["reason"])

    def test_identical_results_from_two_engines_is_a_bug_not_a_tie(self):
        # Recorded as an assertion so a future regression is caught by its symptom, which is what it looked like.
        results = json.loads((bakeoff.FIXTURES / "results.json").read_text(encoding="utf-8"))["results"]
        for case, engines in results.items():
            if len(engines) < 2:
                continue
            wers = {name: row.get("wer") for name, row in engines.items() if row.get("wer") is not None}
            if len(wers) == 2:
                self.assertNotEqual(list(wers.values())[0], list(wers.values())[1],
                                    f"{case}: two engines produced the same word error rate, which usually means one ran twice")


class WhisperConfigTests(unittest.TestCase):
    """The library setting whose default made Whisper look broken.

    Pinned because it is not a tuning choice: without it, 90 s of clear speech produced ONE word, and a benchmark reporting
    that would have been measuring a known failure mode of `faster-whisper` rather than the engine.
    """

    def test_previous_text_is_not_used_as_context(self):
        source = Path("tests/asr_bakeoff.py").read_text(encoding="utf-8")
        runner = source[source.index("def _run_faster_whisper"):]
        runner = runner[:runner.index("\nRUNNERS")] if "\nRUNNERS" in runner else runner
        # Anchored on the CALL, not on any mention: the comment above it names the setting too, so a plain `assertIn` passed
        # even when the argument had been removed from the call - which is how this test first failed to catch its mutation.
        # `[^;]*` rather than `[^)]*`: the argument list contains `str(path)`, so a pattern that stops at the first `)` can
        # never reach the setting - which is why the previous version matched nothing even against the correct code.
        self.assertRegex(runner, r"model\.transcribe\([^;]*condition_on_previous_text=False")

    def test_the_reason_is_recorded_beside_the_setting(self):
        # A setting changed without its reason is a setting someone reverts.
        source = Path("tests/asr_bakeoff.py").read_text(encoding="utf-8")
        at = source.index("condition_on_previous_text=False")
        self.assertIn("derailed", source[at - 700:at + 200])
