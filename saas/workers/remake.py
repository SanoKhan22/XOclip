"""Render a replacement for a recorded clip from a staged original source."""

from decimal import Decimal
from pathlib import Path
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StrictBool, field_validator, model_validator


CENTISECOND = Decimal("0.01")
Seconds = Annotated[Decimal, Field(ge=0, allow_inf_nan=False)]


class ClipEdit(BaseModel):
    model_config = ConfigDict(extra="forbid")

    start: Seconds
    end: Seconds
    captions: StrictBool | None = None
    style: Literal["bounce", "hype", "clean"] | None = None
    layout: Literal["blur", "zoom", "crop", "gameplay"] | None = None
    hook: str | None = Field(default=None, max_length=60)
    title: str | None = Field(default=None, max_length=100)
    description: str | None = Field(default=None, max_length=2000)
    facecam_mode: Literal["overlay", "split"] | None = None
    facecam_corner: Literal["top-left", "top-right", "bottom-left", "bottom-right"] | None = None
    facecam_side: Literal["top", "bottom"] | None = None
    facecam_ratio: Literal[30, 50, 70] | None = None

    @field_validator("hook", "title", "description")
    @classmethod
    def validate_text(cls, value):
        if value is not None and chr(0) in value:
            raise ValueError("Text cannot contain a null character.")
        return value

    @model_validator(mode="after")
    def validate_range(self):
        try:
            self.start = self.start.quantize(CENTISECOND)
            self.end = self.end.quantize(CENTISECOND)
        except ArithmeticError:
            raise ValueError("Those times aren't valid.") from None
        if not 3 <= self.end - self.start <= 180:
            raise ValueError("A clip can be 3 to 180 seconds long.")
        return self


def render_edit(source: Path, work: Path, original: dict, edit: ClipEdit, *, check_active=lambda: None) -> dict:
    """Write the remake MP4 and cover to a new scratch directory."""
    from studio import media, recorded, render

    check_active()
    info = media.probe(source)
    if edit.end > Decimal(str(info["duration"])):
        raise ValueError("The clip extends past the end of the source.")

    work.mkdir(parents=True, exist_ok=False)
    clip = {key: original[key] for key in ("score", "reason", "hashtags", "title", "description", "hook", "facecam")
            if key in original and original[key] is not None}
    clip = {"score": None, "hashtags": [], "title": "", "description": "", "hook": ""} | clip
    for key in ("style", "layout", "captions", "facecam_mode", "facecam_corner", "facecam_side", "facecam_ratio"):
        value = original.get(key)
        clip[key] = recorded.DEFAULTS[key] if value is None else value
    clip.update(edit.model_dump(exclude_none=True))
    clip.update(id="remake", start=float(edit.start), end=float(edit.end))

    job = {**info, "dir": str(work), "source_path": str(source), "kind": "video"}
    if clip["layout"] == "gameplay" and not clip.get("facecam"):
        clip["facecam"] = recorded._facecam(job)
    words = _source_words(source, work, clip) if clip["captions"] else []
    render.install_fonts()
    recorded.render_one(job, clip, words, checkpoint=lambda _: check_active(), log=lambda _: None,
                        clip_ready=lambda *_: None)
    if clip["status"] != "done":
        raise RuntimeError("Could not render the replacement clip.")
    return clip


def _source_words(source, work, clip):
    from studio import media, transcripts

    offset = max(0.0, clip["start"] - 1)
    duration = clip["end"] + 1 - offset
    wav = work / "captions.wav"
    media.run(["ffmpeg", "-v", "error", "-ss", f"{offset:.2f}", "-i", str(source), "-t", f"{duration:.2f}",
               "-vn", "-ac", "1", "-ar", "16000", "-af", "aresample=async=1:first_pts=0",
               "-c:a", "pcm_s16le", str(wav)], timeout=120)
    words = transcripts.words(media.load_audio(wav))
    return [dict(word, s=word["s"] + offset, e=word["e"] + offset) for word in words]
