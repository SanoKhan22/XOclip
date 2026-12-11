# ASR fixtures

**These are synthesised, and this README says so because the numbers they produce are only meaningful in that light.**

Each case is `espeak-ng` speech generated from **known text**, with the reference transcript laid out from the same text and
the measured audio durations. The ground truth is therefore **exact by construction** rather than a human transcription this
repository does not have — and it is not invented prose either: the words in `reference.json` are the words that were spoken.

| case | what it is | length |
| --- | --- | --- |
| `english-speech` | "the octopus escaped the tank and nobody noticed" | 3.7 s |
| `multilingual` | the same, in French | 3.3 s |
| `noisy` | the English sentence with white noise mixed in at a stated amplitude | 3.7 s |
| `multi-speaker` | two alternating voices (`en-us`, `en-gb`) | 5.2 s |
| `silent` | digital silence, empty reference | 3.0 s |
| `long-vod` | four different sentences cycled to 90 s, so there are many windows | 90 s |

Regenerate with `mkfix.sh` (English/French/silent), `mkfix2.sh` (noisy/multi-speaker), `build_longvod.sh` (long-vod) and the
matching `mkref*.py`. They need `espeak-ng` and `ffmpeg` and run inside `xoclip:preview`.

## What these can and cannot tell you

They measure the **machinery** honestly: word error, timestamp error, dropout, speed and peak memory against exact ground
truth. They do **not** stand in for real recordings. Synthesised speech has no room noise, no crosstalk from real people, no
accents and no codec damage, so both engines score far worse here than they would on a stream. A ranking from these files is a
statement about synthetic speech only.

Two fixture lessons worth keeping:

* **A looped file is not a long file.** The first `long-vod` repeated one 3.7 s sentence 25 times, and Whisper responded by
  hallucinating a repeated phrase — measuring the loop rather than the engine. It now cycles four different sentences.
* **Timings are derived, not detected.** `espeak-ng` does not report per-word onsets, so word starts are proportional to word
  length within a measured sentence duration. That is close enough to compare two engines against the same reference, and it
  is not claimed to be frame-accurate.
