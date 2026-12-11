# english-speech

**This fixture is a tone, not speech, and its reference transcript is empty on purpose.**

It exists so the bake-off harness can be exercised end to end - the audio decodes, the engine runs, the alignment and
metrics produce numbers - without shipping a recording of a person. A real bake-off needs real speech with a hand-checked
transcript, which this repository does not contain and which must not be invented: an ASR benchmark scored against a
fabricated reference measures the fabricator, not the engine.

With an empty reference the metrics correctly report `n/a` rather than a perfect score, which is the same distinction the
harness makes for a missing engine.

To make this a real case, replace `audio.wav` with 16 kHz mono speech and `reference.json` with a `[{w, s, e}]` list checked
by a person.
