"""The transcript substrate (Goals.md G2.2).

Three things this module exists to fix, each measured before it was written:

1. **Words had no identity.** The stored shape is `{w, s, e}`, so a word could only be named by its position in time.
   After a trim those timestamps shift, which makes a saved caption correction impossible to hold against "that word".
   Every word now carries `w<index>` scoped to an attempt, so identity survives a trim and is stable on rebuild.

2. **Coverage could not be distinguished from absence.** A real row measured `coverage_start=326.83,
   coverage_end=1200.16` for a 1200 s window - a quarter of the source has no words at all. The endpoint returned every
   word with no coverage, so a client could not tell "no speech in this window" from "not transcribed yet" from "no
   transcript". `classify_coverage` separates all four states.

3. **The editor had no window.** A 3-hour VOD shipped its entire transcript to paint one clip. `window_words` returns
   only what overlaps the requested range, keeping a word that straddles an edge because cutting it would drop speech
   that is audibly inside the clip.

Two semantics are kept deliberately distinct, because conflating them would silently silence audio:

- **hide** omits the caption and leaves audio and image intact;
- **cut** is a timeline operation that changes both.

Neither is stored here. G2.2 says edits belong in the edit document (G2.3), and the source transcript is immutable -
so this module reads, and never writes, transcript content.
"""
from __future__ import annotations

from dataclasses import dataclass, field


@dataclass(frozen=True)
class Word:
    """One spoken word with a stable id.

    The id is `w<index>` inside the attempt that produced it. It is not a content hash: two identical words at the same
    millisecond would collide, and the source transcript for an attempt is immutable, so the index is already unique
    and stable. The attempt id travels with the document, because `w3` names a different word in a different attempt.
    """

    id: str
    text: str
    s: float
    e: float
    speaker: str | None = None

    def hidden_semantics(self) -> str:
        """Hiding removes the caption and nothing else. The word still has audio and still occupies time."""
        return "caption_omitted"

    def cut_semantics(self) -> str:
        """Cutting changes the timeline. It is not a caption flag, and storing it as one would mute speech."""
        return "timeline_operation"


@dataclass
class TranscriptDoc:
    attempt_id: str
    words: list[Word]
    coverage_start: float | None = None
    coverage_end: float | None = None
    model: str | None = None
    language: str | None = None
    extra: dict = field(default_factory=dict)


def build_doc(attempt_id: str, raw_words, coverage_start=None, coverage_end=None,
              model=None, language=None) -> TranscriptDoc:
    """Turn the stored `{w, s, e}` list into words that can be referenced.

    Malformed rows are skipped rather than raising: a transcript with one bad entry should still be readable, and a
    500 here would deny a creator the whole transcript because of a single bad word.
    """
    words: list[Word] = []
    for index, item in enumerate(raw_words or []):
        if not isinstance(item, dict):
            continue
        text = item.get("w")
        start = item.get("s")
        end = item.get("e")
        if not isinstance(text, str) or not isinstance(start, (int, float)) or not isinstance(end, (int, float)):
            continue
        words.append(Word(id=f"w{index}", text=text, s=float(start), e=float(end),
                          speaker=item.get("spk") if isinstance(item.get("spk"), str) else None))
    return TranscriptDoc(attempt_id=attempt_id, words=words, coverage_start=coverage_start,
                         coverage_end=coverage_end, model=model, language=language)


def window_words(words, start: float, end: float) -> list[Word]:
    """Words overlapping `[start, end)`.

    A word that begins before the window and continues into it is kept: dropping it would remove speech the viewer can
    hear. A word wholly outside the window is not.
    """
    if end <= start:
        return []
    return [w for w in words if w.e > start and w.s < end]


def visible_words(words, hidden_ids) -> list[Word]:
    """The words that still belong in the caption.

    Hiding is a caption operation only. The audio is untouched and the surviving words keep their original start and end,
    so nothing is retimed - a hidden word becomes a silence in the caption, not a removed interval in the timeline. That
    is the difference from a cut, which changes both the audio and the image.

    The hidden set is passed in rather than stored here: G2.2 keeps the source transcript immutable, and where the flags
    live is the edit document's business (G2.3).
    """
    hidden = hidden_ids or set()
    return [word for word in words if word.id not in hidden]


def classify_coverage(coverage_start, coverage_end, window_start: float, window_end: float,
                      word_count: int | None = None) -> str:
    """Which of five states a requested window is in.

    - `absent`    no transcript at all
    - `uncovered` the transcript does not reach this window, so we have not looked here
    - `partial`   the window straddles the edge of coverage
    - `full`      inside coverage and it has words
    - `empty`     inside coverage and there is genuinely no speech

    `empty` was added after measuring production: this transcript has a real 246-second silence from 340.3 s to
    586.3 s, and a 400-500 s window inside coverage has no words. Calling that `full` told the panel captions were
    available over silence. `empty` requires the word count, because coverage alone cannot tell silence from speech.

    `absent` and `uncovered` must never be reported as `empty`: both mean we do not know, and claiming no speech
    where we have not looked is a lie the creator cannot see through.
    """
    if coverage_start is None or coverage_end is None:
        return "absent"
    if window_end <= coverage_start or window_start >= coverage_end:
        return "uncovered"
    if window_start >= coverage_start and window_end <= coverage_end:
        if word_count is not None and word_count == 0:
            return "empty"
        return "full"
    return "partial"
