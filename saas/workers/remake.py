"""Render a replacement for a recorded clip from a staged original source."""

from decimal import Decimal
from pathlib import Path
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StrictBool, field_validator, model_validator

# Re-exported so a caller who already depends on this module does not have to know where the table lives.
from saas.caption_styles import caption_style_names  # noqa: E402  (after pydantic, so the import order reads naturally)


CENTISECOND = Decimal("0.01")
Seconds = Annotated[Decimal, Field(ge=0, allow_inf_nan=False)]


class ClipEdit(BaseModel):
    model_config = ConfigDict(extra="forbid")

    start: Seconds
    end: Seconds
    captions: StrictBool | None = None
    # NOT a literal list. It was `Literal["bounce", "hype", "clean"]`, which silently rejected the one-word styles the
    # product added later: the editor offered them, the engine could draw them, and the export endpoint answered 422.
    # Taking the keys from the engine's own table means a new style is reachable the moment it is drawable.
    style: str | None = None

    @field_validator("style")
    @classmethod
    def _known_style(cls, value):
        """Refuse a style the engine cannot draw, rather than letting `STYLES.get` silently substitute Bounce.

        A name that is not drawable is a client bug and a 422 says so, where a quiet fallback would render a clip in a
        style nobody chose.

        The names come from `saas.caption_styles`, NOT from `studio.render`. Importing `studio` here made this validator
        unusable on the API: the API image ships `saas` only, so every export request raised
        `ModuleNotFoundError: No module named 'studio'` and answered 500, while this checkout passed because `studio` is
        importable locally. `studio/render.py::STYLES` remains the authority for what each style looks like, and a test
        keeps the two lists in step.
        """
        if value is None:
            return value
        from saas.caption_styles import caption_style_names

        if value not in caption_style_names():
            raise ValueError(f"Unknown caption style {value!r}.")
        return value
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


def render_edit(source: Path, work: Path, original: dict, edit: ClipEdit, *, check_active=lambda: None,
                document: dict | None = None, stored_words: list[dict] | None = None) -> dict:
    """Write the remake MP4 and cover to a new scratch directory.

    When `document` is supplied - the saved edit document - the render is derived from it through
    `export.plan_export`, so hidden words and corrections actually reach the file. Without it the older flat path is
    used unchanged, which is what an account that never opened the editor still has.

    `stored_words` are the transcript's words in source time. They are preferred over transcribing again because a
    second pass produces different timings and drifts the captions off the voice.
    """
    from studio import media, recorded, render

    check_active()
    info = media.probe(source)
    if edit.end > Decimal(str(info["duration"])):
        raise ValueError("The clip extends past the end of the source.")
    if document is not None:
        return _render_document(source, work, original, edit, document, stored_words, info,
                                check_active=check_active)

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


def _render_document(source, work, original, edit, document, stored_words, info, *, check_active) -> dict:
    """Render from the saved edit document, so the file matches what the editor showed."""
    from studio import media, recorded, render

    from .export import ExportError, clip_from_plan, plan_export

    # The words the document was written against. Stored ones are preferred; transcribing here is the fallback for a
    # clip whose transcript was never published, and it runs over the source rather than the segment so the document's
    # own time map still applies.
    # The transcription scratch is a SIBLING of `work`, not a child. `work` is created below with `exist_ok=False` as a
    # guard that the render directory is fresh, so writing words underneath it first made that guard raise FileExistsError.
    source_words = stored_words or _source_words(source, work.parent / (work.name + "-words"), {
        "start": 0.0, "end": float(info["duration"])})
    try:
        # The flat edit is passed as a fallback, not as an override: a creator who never opened the full editor makes
        # their choice in the quick dialog, which sends style/layout on the edit rather than writing them to a document.
        # Dropping them here would make the dropdown memorably ignore the choice.
        plan = plan_export(document, source_words, hook=edit.hook or "",
                           settings={"captions": edit.captions if edit.captions is not None else True,
                                     "style": edit.style, "layout": edit.layout})
    except ExportError as refusal:
        # Its message is written for a creator, so it is raised as-is rather than wrapped in a generic failure.
        raise ValueError(str(refusal)) from None
    if not plan.words:
        # Rendering captions from an empty word list would produce a silent, captionless clip with no error. Say so.
        raise ValueError("This edit hides every word in the clip, so there is nothing to caption. Re-enable some words.")

    work.mkdir(parents=True, exist_ok=False)
    clip = clip_from_plan(plan, {key: original[key] for key in
                                 ("score", "reason", "hashtags", "title", "description", "facecam")
                                 if key in original and original[key] is not None})
    clip = {"score": None, "hashtags": [], "title": "", "description": "", "hook": ""} | clip
    # The document speaks for style, layout and captions; the flat edit still speaks for the facecam, which the document
    # does not carry yet.
    for key in ("facecam_mode", "facecam_corner", "facecam_side", "facecam_ratio"):
        value = original.get(key)
        clip[key] = recorded.DEFAULTS[key] if value is None else value
        sent = getattr(edit, key, None)
        if sent is not None:
            clip[key] = sent
    clip["id"] = "remake"

    job = {**info, "dir": str(work), "source_path": str(source), "kind": "video"}
    if clip["layout"] == "gameplay" and not clip.get("facecam"):
        clip["facecam"] = recorded._facecam(job)
    render.install_fonts()
    # `render_one` does not raise: it catches the failure into `clip["error"]` and calls `log`. Passing `log=lambda _: None`
    # threw that message away and then raised "Could not render the edited clip.", so a worker log said only that something
    # went wrong - which is what made this export failure untraceable. Keep the reason and put it in the exception.
    failures: list[str] = []
    recorded.render_one(job, clip, list(plan.words), checkpoint=lambda _: check_active(),
                        log=failures.append, clip_ready=lambda *_: None)
    if clip["status"] != "done":
        # `error` is the creator-facing text `safe.friendly` produced; the log line says which stage failed.
        reason = (clip.get("error") or (failures[-1] if failures else None) or "the renderer stopped").strip()
        raise RuntimeError(f"Could not render the edited clip: {reason}")
    return clip


def _source_words(source, work, clip):
    from studio import media, transcripts

    offset = max(0.0, clip["start"] - 1)
    duration = clip["end"] + 1 - offset
    # The directory has to exist before ffmpeg is asked to write into it. It did not: the fallback path (a clip whose
    # transcript was never published) failed with "Error opening output ... words/captions.wav: No such file or
    # directory", and because the renderer's log was discarded the worker only reported "RuntimeError". Creating it here
    # keeps the caller from having to know this function's internals.
    work.mkdir(parents=True, exist_ok=True)
    wav = work / "captions.wav"
    media.run(["ffmpeg", "-v", "error", "-ss", f"{offset:.2f}", "-i", str(source), "-t", f"{duration:.2f}",
               "-vn", "-ac", "1", "-ar", "16000", "-af", "aresample=async=1:first_pts=0",
               "-c:a", "pcm_s16le", str(wav)], timeout=120)
    words = transcripts.words(media.load_audio(wav))
    return [dict(word, s=word["s"] + offset, e=word["e"] + offset) for word in words]
