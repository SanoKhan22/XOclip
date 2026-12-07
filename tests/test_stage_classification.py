"""Every stage sentence the worker sends must classify to a named stage.

G1.4's point is that a creator can see where the time went. That only works if the worker's own sentences map
to the closed stage vocabulary. A live job (73c4b4f5) showed three of the five real sentences classifying as
`unknown`, so `stage_spans` reported only curation and done - acquisition, transcription and first output were
silently missing. These are the exact strings the worker sends.
"""
import sys
import unittest

sys.path.insert(0, ".")

from saas.data.stages import Stage, classify

WORKER_SENTENCES = [
    ("Getting the audio", Stage.acquisition),
    ("Writing the transcript", Stage.transcription),
    ("Finding the best moments", Stage.curation),
    ("Finishing the clips", Stage.first_output),
    ("Rendering complete", Stage.done),
]


class WorkerSentenceTests(unittest.TestCase):
    def test_every_worker_sentence_is_classified(self):
        for sentence, expected in WORKER_SENTENCES:
            with self.subTest(sentence=sentence):
                self.assertIs(classify(sentence), expected,
                              f"{sentence!r} must classify as {expected.value}, not {classify(sentence).value}")

    def test_no_worker_sentence_is_unknown(self):
        # `unknown` is right for a sentence the vocabulary has never seen; it is wrong for one the worker sends
        # on every job. This guard is what would have caught the original defect.
        for sentence, _ in WORKER_SENTENCES:
            with self.subTest(sentence=sentence):
                self.assertIsNot(classify(sentence), Stage.unknown)

    def test_a_new_sentence_still_reports_unknown(self):
        # The fallback must keep working: guessing would mislabel a stage that has not been taught.
        self.assertIs(classify("Uploading something new"), Stage.unknown)
        self.assertIs(classify(None), Stage.unknown)


if __name__ == "__main__":
    unittest.main(verbosity=2)
