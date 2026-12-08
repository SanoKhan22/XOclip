"""The source -> output time map (Goals.md G2.3.3).

One map serves captions and audio. If they mapped independently they would drift and captions would slide off the
speech, so there is exactly one implementation and both consume it.

Intervals are half-open `[start, end)`, which is what makes the boundary unambiguous: the end of a segment is not part
of it, so a frame on the boundary belongs to neither side and cannot be counted twice.
"""
from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class CutPoint:
    """A source range that does not survive into the output. `end_us` is None for the tail of the source."""

    start_us: int
    end_us: int | None


class TimeMap:
    """Built from a validated document's segments. Immutable and cheap to construct."""

    def __init__(self, document: dict):
        self._segments = sorted(
            ((s["source_start_us"], s["source_end_us"], s["output_start_us"]) for s in document["segments"]),
            key=lambda s: s[2],
        )
        self._output_duration = 0
        records = []
        for source_start, source_end, output_start in self._segments:
            length = source_end - source_start
            records.append((source_start, source_end, output_start))
            self._output_duration = max(self._output_duration, output_start + length)
        self._records = tuple(records)

    @property
    def output_duration_us(self) -> int:
        return self._output_duration

    def source_to_output(self, source_us: int) -> int | None:
        """Where a source instant lands in the output, or None when it was cut."""
        if source_us < 0:
            return None
        for source_start, source_end, output_start in self._records:
            if source_start <= source_us < source_end:
                return output_start + (source_us - source_start)
        return None

    def output_to_source(self, output_us: int) -> int | None:
        """Where an output instant came from. The inverse, used when cutting captions out of the source."""
        if output_us < 0:
            return None
        for source_start, source_end, output_start in self._records:
            length = source_end - source_start
            if output_start <= output_us < output_start + length:
                return source_start + (output_us - output_start)
        return None

    def cuts(self) -> list[CutPoint]:
        """Source ranges that do not survive.

        Only ranges *between* kept segments are reported, plus anything before the first. A tail after the last segment is
        not reported because the caller does not know the source length here; export decides that with the real duration.
        """
        cuts: list[CutPoint] = []
        ordered = sorted(self._records, key=lambda r: r[0])
        if ordered and ordered[0][0] > 0:
            cuts.append(CutPoint(0, ordered[0][0]))
        for previous, current in zip(ordered, ordered[1:]):
            if current[0] > previous[1]:
                cuts.append(CutPoint(previous[1], current[0]))
        return cuts
