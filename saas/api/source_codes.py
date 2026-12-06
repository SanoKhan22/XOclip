"""Typed reasons for a source that cannot be used.

Goals.md G1.1. The preview path already refuses bad sources, but it did so with a bare `HTTPException`
carrying a human sentence. A client can *read* that but cannot *act* on it: "connect a channel", "that
video is not yours" and "your remaining time is too short" need three different remedies, and telling
them apart by matching prose is fragile.

So every refusal carries a stable code beside the sentence. The sentence stays exactly as it was, because
clients already show it and the wording is the product copy.
"""

from enum import Enum


class SourceReason(str, Enum):
    """The closed set of ways a source can be refused.

    Closed on purpose: a client may switch on these exhaustively, and a new case has to be added
    deliberately rather than appearing as an unhandled string.
    """

    channel_not_connected = "channel_not_connected"
    not_configured = "not_configured"
    malformed_url = "malformed_url"
    not_found = "not_found"
    wrong_channel = "wrong_channel"
    no_duration = "no_duration"
    invalid_range = "invalid_range"
    range_exceeds_allowance = "range_exceeds_allowance"
    provider_unavailable = "provider_unavailable"
    # The recording is longer than the import limit. Distinct from `invalid_range`, which is a bad selection.
    too_long = "too_long"


# Status codes chosen so the client's generic handling does the right thing without a special case:
# a missing prerequisite and a wrong video are client errors, an exhausted allowance is a rate limit
# (wait and retry differs from fix the request), and an upstream problem is a server error.
_STATUS = {
    SourceReason.channel_not_connected: 409,
    SourceReason.not_configured: 503,
    SourceReason.malformed_url: 422,
    SourceReason.not_found: 404,
    SourceReason.wrong_channel: 422,
    SourceReason.no_duration: 422,
    SourceReason.invalid_range: 422,
    SourceReason.range_exceeds_allowance: 429,
    SourceReason.provider_unavailable: 503,
    SourceReason.too_long: 422,
}


def envelope(reason: SourceReason, detail: str) -> dict[str, str]:
    """The JSON body for a refused source.

    `detail` is kept as the single string clients already read; `reason` is additive so nothing that
    shows the sentence has to change.
    """
    return {"detail": detail, "reason": reason.value}


class SourceError(Exception):
    """A refusal that carries both halves, raised where `HTTPException` was raised before."""

    def __init__(self, reason: SourceReason, detail: str):
        super().__init__(detail)
        self.reason = reason
        self.detail = detail

    @property
    def status_code(self) -> int:
        return _STATUS[self.reason]

    def body(self) -> dict[str, str]:
        return envelope(self.reason, self.detail)
