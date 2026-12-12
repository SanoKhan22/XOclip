"""Admit an authenticated workspace's ready uploads into the durable job queue."""

import json
import logging
from pathlib import Path
from tempfile import TemporaryDirectory
from datetime import datetime, timezone
from math import ceil
from typing import Annotated, Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, BackgroundTasks, Header, HTTPException, Request, Response

from saas.data import stages
from pydantic import BaseModel, ConfigDict, ConfigDict, StringConstraints, ValidationError, Field, field_validator

from saas.data import artifacts, creators, jobs, ops, remakes, transcripts, workspaces
from saas.events import emit
from saas.storage.r2 import StorageUnavailable

from .auth import has_job_quota_exemption
from .creators import ClipDefaults
from .dependencies import Database, UserId
from .timing import measure
from . import bulk as bulk_api
from . import share as share_api
from saas.workers.clip_metadata import breakdown_state

from .transcript_doc import build_doc, classify_coverage, window_words
from .uploads import Storage, upload_store

router = APIRouter(prefix="/v1/workspaces/{workspace_id}/jobs", tags=["Jobs"])
MEDIA_LINK_SECONDS = 300
RECENT_JOBS_LIMIT = 10


class NewJob(BaseModel):
    source_id: UUID
    creator_id: UUID | None = None
    options: dict[str, bool | str | int] = Field(default_factory=dict)


class Job(BaseModel):
    id: UUID
    source_id: UUID
    creator_id: UUID | None = None
    # `None` belongs here: ClipDefaults carries optional range_start/range_end, so a creator who has not chosen a
    # window produces `None` for both. Excluding it made every range-less job fail response validation with a 500
    # *after* the row was inserted - the row existed and the client saw an error.
    clip_options: dict[str, bool | str | int | None] = Field(default_factory=dict)
    filename: str | None = None
    status: Literal["queued", "running", "done", "failed", "cancelled"]
    stage: str
    progress: float
    created_at: datetime
    cancel_requested: bool
    pos_in_queue: int | None = None
    # When each stage began (epoch seconds), first sighting wins. Null on jobs that ran before the column
    # existed: unknown, not "no stages happened" (Goals.md G1.4).
    stage_times: dict[str, float] | None = None
    # Derived server-side so a client does not re-implement the arithmetic.
    stage_spans: dict[str, float] = Field(default_factory=dict)
    # "complete" / "partial" / "empty" / "failed" / "cancelled", only once the job is terminal.
    outcome: str | None = None


class RecentJob(Job):
    filename: str
    attempt_count: int
    clip_count: int
    thumbnail_url: str | None = None
    source_seconds: int | None = None
    # One word the card shows: in_progress / ready / empty / partial / failed / cancelled.
    project_state: str | None = None
    # Deliberately null: no retention sweep exists, so any date here would be invented (G2.1).
    retention: str | None = None


class RecentJobs(BaseModel):
    """One page of project cards, plus the cursor for the next page or null.

    The envelope exists so the client never has to infer whether more rows follow. Inferring from a full page is wrong
    in both directions: it advertises a page that does not exist, and the UI then shows a control that resolves to
    nothing.
    """

    jobs: list[RecentJob]
    next_cursor: str | None = None


class Clip(BaseModel):
    id: str
    title: str
    start: float
    end: float
    size: int
    # Derived server-side so every card agrees, and so a client never shows a negative or invented duration.
    duration: float = 0.0
    playback_ready: bool = False
    # `original` until the edit document exists (G2.3). Present now so the field cannot later imply a saved edit.
    edit_status: str = "original"
    thumbnail_url: str | None = None
    score: int | None = None
    reason: str | None = None
    description: str | None = None
    hashtags: list[str] | None = None
    style: str | None = None
    layout: str | None = None
    hook: str | None = None
    captions: bool | None = None
    dimensions: dict[str, dict[str, object]] | None = None
    # `absent` / `sparse` / `complete` (G4.1). A client cannot infer this from `dimensions` alone without re-implementing
    # the rule, and `score: null` versus `score: 0` is the other half of the same distinction.
    breakdown: str | None = None
    recommendation_rank: int | None = None
    media_revision: str | None = None


class ChoiceFilters(BaseModel):
    model_config = ConfigDict(extra="forbid")
    score: Literal["60", "70", "80"] | None = None
    len: Literal["15", "30", "60"] | None = None
    caps: Literal["on", "off"] | None = None


class SearchHit(BaseModel):
    """One matching clip. `rank` is `ts_rank_cd`, a lexical score, and `excerpt` marks the matched words."""

    clip_id: str
    attempt_id: UUID
    job_id: UUID
    title: str | None = None
    rank: float
    excerpt: str | None = None


class ClipChoice(BaseModel):
    model_config = ConfigDict(extra="forbid")
    clip_id: Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_-]{1,48}$")]
    media_revision: Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{32}$")]
    # NOT a literal list. It was `Literal["impression", "download_requested"]` while migration 0037 widened the
    # table to five kinds, so `opened`, `exported` and `published` - the whole point of G4.5 - answered 422 and no
    # outcome event was ever recorded. The names live in one place now so the two cannot drift again.
    kind: artifacts.OutcomeKind
    surface: Literal["grid", "list", "dialog"]
    position: Annotated[int | None, Field(ge=1, le=20)] = None
    sort: Literal["score", "new", "longest", "title"]
    filters: ChoiceFilters = Field(default_factory=ChoiceFilters)
    # Replay protection (migration 0037). The unique index is partial and keyed on this, so a client that retries a POST after
    # a dropped response does not record the outcome twice. Without it `ON CONFLICT DO NOTHING` had nothing to conflict on,
    # and every retry inflated the counts a ranking is judged against.
    event_id: UUID | None = None


class ClipDetails(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
    description: Annotated[str, StringConstraints(max_length=2000)]

    @field_validator("title", "description")
    @classmethod
    def validate_text(cls, value):
        if chr(0) in value:
            raise ValueError("Text cannot contain a null character.")
        return value


class ProjectClip(Clip):
    preview_url: str
    preview_expires_at: int


class ProjectDetail(BaseModel):
    job: Job
    clips: list[ProjectClip]


class TranscriptWord(BaseModel):
    # `w`/`s`/`e` are kept exactly as they were: the transcript panel reads them and an additive change must not
    # break it. `id` is the new stable identity (G2.2) so an edit can name a word after timestamps move.
    w: str
    s: float
    e: float
    id: str | None = None
    speaker: str | None = None


class RecordedTranscript(BaseModel):
    words: list[TranscriptWord]
    word_count: int
    model: str | None
    language: str | None
    # The attempt these ids belong to. `w3` names a different word in a different attempt, so an id is meaningless
    # without it (G2.2).
    attempt_id: UUID | None = None
    # `full` / `partial` / `uncovered` / `absent` for the window that was asked for. `uncovered` and `absent` are
    # different claims and must not be collapsed (G2.2).
    coverage: str | None = None
    coverage_start: float | None = None
    coverage_end: float | None = None
    # True when a window was applied, so the client knows `words` is a slice rather than the whole transcript.
    windowed: bool = False
    coverage_start: float | None
    coverage_end: float | None
    source_preview_url: str


class ClipLinks(BaseModel):
    preview_url: str
    download_url: str
    expires_in: int


def outcome(status: str, clips: int) -> str | None:
    """How a finished job actually went, so a creator is not told "failed" about clips they received.

    Partial success is the rule from Goals.md G1.4: at least one playable clip means the job produced
    something. Reporting that as a failure invites a re-submit and a second charge for clips already delivered.
    """
    if status == "done":
        # Done with nothing playable is a real outcome, and distinct from never having finished.
        return "complete" if clips > 0 else "empty"
    if status in ("failed", "cancelled"):
        return "partial" if clips > 0 else status
    # A job still running has no outcome yet; inventing one would make the UI show a result too early.
    return None


def _view(row):
    row = {**row, "cancel_requested": row["cancel_requested_at"] is not None}
    place = row.pop("queue_place", None)
    # A job that is not waiting has no place, whatever the row said before the status changed. Deciding it here
    # keeps every response consistent: a cancel returns the same view a later read would.
    waiting = row["status"] == "queued" and not row["cancel_requested"]
    row["pos_in_queue"] = place if waiting and place is not None else None
    # Stage timing is derived here so every response agrees, the same reason the queue place is decided here.
    times = row.get("stage_times")
    row["stage_spans"] = stages.spans(times) if isinstance(times, dict) else {}
    clips = row.get("clip_count")
    row["outcome"] = outcome(row["status"], clips) if clips is not None else None
    return row


def _get_job(conn, workspace_id, job_id, user_id, *, lock=False):
    row = jobs.for_member(conn, workspace_id, job_id, user_id, lock=lock)
    if row is None:
        raise HTTPException(404, "Job not found.")
    return row


def _notify(dispatch, job_id, attempt_id):
    try:
        dispatch(job_id, attempt_id)
    except Exception as exc:
        emit("job.dispatch_failed", job_id=job_id, attempt_id=attempt_id, component="api",
             level=logging.WARNING, error_code=type(exc).__name__)


@router.post("", response_model=Job, status_code=202)
def submit(workspace_id: UUID, body: NewJob, request: Request, background: BackgroundTasks,
           idempotency_key: Annotated[UUID, Header(alias="Idempotency-Key")], user_id: UserId, conn: Database):
    if workspaces.get_for_user(conn, workspace_id, user_id) is None:
        raise HTTPException(404, "Workspace not found.")
    jobs.lock_admission(conn, workspace_id)
    existing = jobs.by_key(conn, workspace_id, idempotency_key)
    if existing is not None:
        if (existing["source_id"], existing["creator_id"], existing["clip_overrides"]) != (body.source_id, body.creator_id, body.options):
            raise HTTPException(409, "This idempotency key belongs to a different job submission.")
        return _view(existing)
    settings = request.app.state.settings
    if settings.operator_emails is not None and ops.admission(conn, lock=True)["paused"]:
        raise HTTPException(503, "New clip jobs are temporarily paused. Your upload is saved.")
    source = jobs.ready_source(conn, workspace_id, body.source_id)
    if source is None:
        raise HTTPException(409, "Choose a ready upload in this workspace.")
    source_seconds = source["source_seconds"]
    if not has_job_quota_exemption(request):
        source_limit = settings.max_daily_source_seconds
        if source_limit is not None:
            if source_seconds is None:
                raise HTTPException(409, "Verify the length of this upload before making clips.")
            if source_seconds > source_limit:
                raise HTTPException(422, "This video exceeds your daily processing allowance. Trim it and try again.")
            jobs.lock_account_usage(conn, user_id)
            usage = jobs.processing_usage(conn, user_id)
            if usage["used_seconds"] + source_seconds > source_limit:
                retry_after = max(1, ceil((usage["resets_at"] - datetime.now(timezone.utc)).total_seconds()))
                raise HTTPException(429, "This video exceeds your remaining processing time. Use a shorter video or try again after midnight UTC.",
                                    headers={"Retry-After": str(retry_after)})
        if settings.max_daily_jobs_per_workspace is not None:
            daily = jobs.daily_admissions(conn, workspace_id)
            if daily["used"] >= settings.max_daily_jobs_per_workspace:
                raise HTTPException(429, "Daily clip job limit reached. Try again after midnight UTC.",
                                    headers={"Retry-After": str(daily["retry_after"])})
        if jobs.active_count(conn, workspace_id) >= settings.max_active_jobs_per_workspace:
            raise HTTPException(429, "This workspace already has the maximum number of active jobs.")

    defaults = {}
    if body.creator_id is not None:
        creator = creators.get(conn, workspace_id, body.creator_id)
        if creator is None:
            raise HTTPException(404, "Creator not found.")
        defaults = creator["defaults"]
    try:
        # Always resolve to a full set of defaults. The previous `if defaults or body.options else {}` produced an
        # EMPTY dict whenever a creator had no stored defaults and the client sent none - which is what the
        # dashboard sends when its Options panel was never opened. The job then carried no caption, size or count
        # settings at all, so the worker ran on its own fallbacks and the creator's choices were silently lost.
        effective = ClipDefaults.model_validate(defaults | body.options).model_dump()
    except ValidationError:
        raise HTTPException(422, "Invalid clip options.") from None
    job = jobs.create(conn, workspace_id, body.source_id, user_id, idempotency_key, source_seconds,
                      creator_id=body.creator_id, clip_options=effective, overrides=body.options)
    dispatch = request.app.state.job_dispatch
    background.add_task(emit, "job.admitted", job_id=job["id"], attempt_id=job["attempt_id"], component="api",
                        source_seconds=source_seconds)
    if dispatch is not None:
        # The function-scoped transaction commits before the response's background tasks run.
        background.add_task(_notify, dispatch, job["id"], job["attempt_id"])
    return _view(job)


def page_bounds(fetched: int, limit: int) -> tuple[int, bool]:
    """How many rows to ask for, and whether a cursor should be reported.

    The page asks for one more row than it returns. That extra row is the only honest way to know whether another page
    exists: a full page that happens to be the last one must not advertise a cursor, and a client inferring the cursor
    from `len(rows) == limit` cannot tell those apart. Returns the limit to query with and whether more rows follow.
    """
    return limit + 1, fetched > limit


@router.get("", response_model=RecentJobs)
def recent(workspace_id: UUID, request: Request, response: Response, user_id: UserId, conn: Database,
           before: UUID | None = None, creator_id: UUID | None = None):
    if workspaces.get_for_user(conn, workspace_id, user_id) is None:
        raise HTTPException(404, "Workspace not found.")
    response.headers["Cache-Control"] = "no-store"
    limit, _ = page_bounds(0, RECENT_JOBS_LIMIT)
    rows = jobs.recent_for_member(conn, workspace_id, user_id, limit=limit, before=before, creator_id=creator_id)
    _, more = page_bounds(len(rows), RECENT_JOBS_LIMIT)
    rows = rows[:RECENT_JOBS_LIMIT]
    return RecentJobs(jobs=recent_cards(rows, request),
                      next_cursor=str(rows[-1]["id"]) if more and rows else None)


def recent_cards(rows, request):
    for row in rows:
        key = row.pop("thumbnail_key")
        if key:
            with measure("signing"):
                row["thumbnail_url"] = upload_store(request).sign_thumbnail(key, MEDIA_LINK_SECONDS)
        # Derived here so every card agrees and no client reimplements the rules (G2.1).
        row["project_state"] = project_state(row.get("status"), row.get("outcome"), row.get("clip_count") or 0)
        row["retention"] = retention_hint()
    return [_view(row) for row in rows]


@router.get("/{job_id}", response_model=Job)
def get_job(workspace_id: UUID, job_id: UUID, user_id: UserId, conn: Database):
    return _view(_get_job(conn, workspace_id, job_id, user_id))


@router.post("/{job_id}/cancel", response_model=Job)
def cancel(workspace_id: UUID, job_id: UUID, user_id: UserId, conn: Database):
    job = _get_job(conn, workspace_id, job_id, user_id, lock=True)
    if job["status"] in ("done", "failed"):
        raise HTTPException(409, "This job has already finished.")
    if job["cancel_requested_at"] is None and job["status"] != "cancelled":
        job = {**job, **jobs.request_cancel(conn, job_id, queued=job["status"] == "queued")}
    return _view(job)


class BulkDelete(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ids: list[str]
    # Duplicating a batch is a batch of renders, so it needs an explicit acknowledgement. Ignored by the other bulk
    # actions, which cost nothing.
    confirmed: bool = False


# Duplicating is far more expensive than favouriting: each one is a full render. The generic bulk ceiling of 50 is
# therefore a 50x cost surprise, so duplicate carries its own smaller limit and asks for confirmation above a single
# item. Measured cause: one press produced 9 jobs at the same second with no cap and no prompt.
MAX_DUPLICATES = 5


def duplicate_guard(ids, *, confirmed: bool = False) -> None:
    """Refuse a duplicate batch that is too large or unconfirmed.

    Returns None when the batch may proceed and raises ValueError when it may not, so the route can turn the refusal into
    a 422 that names the cost rather than a generic validation message.
    """
    if len(ids) > MAX_DUPLICATES:
        raise ValueError(f"Duplicate at most {MAX_DUPLICATES} videos at once — each one is a full render.")
    if len(ids) > 1 and not confirmed:
        raise ValueError("Confirm that you want to duplicate these videos — each one is a full render.")


def duplicate_request(original) -> dict:
    """The submission body that reproduces a project.

    A duplicate is defined by the source and the recipe, not by copying the clips: those are the inputs that decide the
    output, and the worker is deterministic given them. The idempotency key is deliberately NOT carried over — reusing
    it would return the original job through `by_key` and the duplicate would silently never happen.
    """
    return {
        "source_id": str(original["source_id"]),
        "options": dict(original.get("clip_options") or {}),
        "creator_id": original.get("creator_id"),
    }


def delete_refusal(job) -> str | None:
    """Why this job may not be deleted, or None if it may.

    Extracted so the single delete and the bulk delete cannot drift. Measured live: deleting an already-deleted job
    answered `ok: true`, which let a bulk UI report a success it did not achieve - the caller could not tell "this was
    removed now" from "this was already gone". Both paths use this rule.
    """
    if job.get("deleted_at") is not None:
        return "Already deleted."
    if job.get("status") in ("queued", "running"):
        return "Wait for processing to finish before deleting this video."
    return None


def project_state(status: str, outcome: str | None, clips: int) -> str:
    """One word a creator can act on, derived from the two facts the job already carries.

    `outcome` separates "finished with nothing playable" from "never finished" (G1.4). This collapses it further into
    what a card shows, keeping `empty` distinct from `failed` for the same reason: a creator who is told "failed" about
    a job that ran submits again and pays twice.
    """
    if status in ("queued", "running"):
        return "in_progress"
    if outcome == "partial" or (clips > 0 and status != "done"):
        return "partial"
    if status == "done":
        return "ready" if clips > 0 else "empty"
    if status == "cancelled":
        return "cancelled"
    return "failed"


def retention_hint(detail: bool = False):
    """Nothing, deliberately.

    G2.1 asks for a *safe* retention hint, and safe means not inventing one. There is no retention mechanism in this
    codebase - nothing sweeps objects and nothing sets a deletion time - so a "kept until" date would be a promise
    that nothing keeps. A null here is the honest answer until a sweep exists.
    """
    return "no_retention_enforced" if detail else None


def clip_card_extras(row, document=None) -> dict:
    """The card fields a creator decides with, derived here so no client re-implements them.

    `duration` is arithmetic the server already has both halves of. `playback_ready` says whether there are bytes to
    play at all - a size of zero means the artifact row exists but nothing was written, which must not render a player.

    THE SAVED DOCUMENT WINS WHEN THERE IS ONE. `clip_artifacts` is only rewritten when an EXPORT finishes
    (`remakes.finish` sets `object_key, start_seconds, end_seconds, title, style, layout, ...`), while saving an edit only
    writes `clip_edits`. A card built from the artifact therefore showed the values from the last render - or from the
    original generation if the clip had never been exported. The owner saw exactly that: style, layout and length synced
    between the two editors and not on the clips grid.

    This is the same rule the renderer already applies (`export.py` reads `geometry.caption_style ?? settings.style`), so
    stating it once here is what makes the grid, the editors and the exported file agree.

    A clip with no document keeps the old behaviour unchanged: most clips have none, and that path works.
    """
    start, end = row.get("start"), row.get("end")
    duration = 0.0
    if isinstance(start, (int, float)) and isinstance(end, (int, float)) and end > start:
        duration = round(float(end) - float(start), 3)
    style, layout, edited = row.get("style"), row.get("layout"), False
    # The heading, for the same reason as style and layout: the artifact is only rewritten when an export finishes, so a
    # card built from it alone shows the heading from the LAST RENDER. The grid's first line IS the hook, so that made an
    # edited heading invisible exactly where a creator scans for it.
    hook = row.get("hook")
    if document:
        edited = True
        document_hook = ((document.get("hook") or {}).get("text") or "").strip()
        if document_hook:
            hook = document_hook
        geometry = document.get("geometry") or {}
        # Only override what the document actually states: an empty geometry must not blank a card that has values.
        style = geometry.get("caption_style") or style
        layout = geometry.get("layout") or layout
        # The OUTPUT length, which is what the creator sees: `end - start` is the source span, so a removed gap or a
        # trim would report the wrong number.
        segments = document.get("segments") or []
        if segments:
            try:
                from .timemap import TimeMap
                output = TimeMap(document).output_duration_us / 1_000_000
                if output > 0:
                    duration = round(output, 3)
            except (KeyError, TypeError, ValueError):
                # A malformed document must not take the grid down; the artifact's arithmetic is still a sane answer.
                pass
    return {
        "duration": duration,
        "playback_ready": bool(row.get("size")),
        "edit_status": "edited" if edited else "original",
        "style": style,
        "layout": layout,
        "hook": hook,
        # Derived here rather than in each client, for the same reason `duration` is: the rule is one rule.
        "breakdown": breakdown_state(row.get("dimensions")),
    }


def _clip_cards(rows, store, *, previews=False):
    for row in rows:
        # Popped before `clip_card_extras` so the document is an argument, not a stray key the model would reject.
        document = row.pop("edit_document", None)
        key = row.pop("thumbnail_key")
        with measure("signing"):
            row["thumbnail_url"] = store.sign_thumbnail(key, MEDIA_LINK_SECONDS) if key else None
            object_key = row.pop("object_key")
            if previews:
                row["preview_expires_at"] = int(datetime.now(timezone.utc).timestamp()) + MEDIA_LINK_SECONDS
                row["preview_url"] = store.sign_artifact(object_key, row["id"], download=False, expires=MEDIA_LINK_SECONDS)
        row.update(clip_card_extras(row, document))
    return rows


@router.get("/{job_id}/detail", response_model=ProjectDetail)
def project_detail(workspace_id: UUID, job_id: UUID, response: Response, user_id: UserId, conn: Database, store: Storage):
    job = _get_job(conn, workspace_id, job_id, user_id)
    response.headers["Cache-Control"] = "no-store"
    rows = artifacts.list_for_member(conn, workspace_id, job_id, user_id) if job["status"] == "done" else []
    return project_cards(store, job, rows)


def project_cards(store, job, rows):
    return {"job": _view(job), "clips": _clip_cards(rows, store, previews=True)}


@router.get("/search/results", response_model=list[SearchHit])
def search_clips(workspace_id: UUID, q: str, user_id: UserId, conn: Database, response: Response,
                 limit: int = 50):
    """Search this workspace's clips by their own words (Goals.md G4.4 C4.5).

    Lexical, not semantic. It finds the words that are in a clip's title, hook, description, hashtags and highlighted
    speech, and nothing else: a creator searching a synonym will not find their clip. That is a real limitation of
    PostgreSQL text search and the response does not hide it.

    The workspace and the asking user are both passed through to the query rather than filtered afterwards, so a non-member
    gets nothing even inside a workspace id they somehow know.
    """
    if limit < 1 or limit > 200:
        raise HTTPException(422, "Ask for between 1 and 200 results.")
    response.headers["Cache-Control"] = "no-store"
    return [dict(row) for row in artifacts.search(conn, workspace_id, user_id, q, limit)]


@router.get("/{job_id}/transcript", response_model=RecordedTranscript)
def read_transcript(workspace_id: UUID, job_id: UUID, response: Response, user_id: UserId,
                    conn: Database, store: Storage, start: float | None = None, end: float | None = None):
    row = transcripts.for_member(conn, workspace_id, job_id, user_id)
    if row is None:
        raise HTTPException(404, "Transcript not available for this video.", headers={"Cache-Control": "no-store"})
    with TemporaryDirectory(prefix="xoclip-transcript-") as directory:
        path = Path(directory) / "words.json"
        store.stage(row["object_key"], row["object_etag"], row["size_bytes"], path, lambda: None)
        try:
            words = json.loads(path.read_text(encoding="utf-8"))
            if not isinstance(words, list) or len(words) != row["word_count"]:
                raise ValueError
            doc = build_doc(str(row["attempt_id"]), words, row.get("coverage_start"), row.get("coverage_end"),
                            row.get("model"), row.get("language"))
            # A window is opt-in. Without `start`/`end` the whole transcript comes back as it always did, so the
            # panel keeps working while the editor asks for just its own range.
            windowed = start is not None and end is not None
            selected = window_words(doc.words, start, end) if windowed else doc.words
            if start is None and end is None:
                coverage = "full" if doc.words else "absent"
            else:
                # The word count is what separates silence from speech; coverage alone cannot tell them apart.
                coverage = classify_coverage(doc.coverage_start, doc.coverage_end, start, end,
                                             word_count=len(selected))
            transcript = RecordedTranscript.model_validate({
                **{k: v for k, v in row.items() if k in ("word_count", "model", "language")},
                "attempt_id": row["attempt_id"],
                "coverage": coverage,
                "coverage_start": doc.coverage_start,
                "coverage_end": doc.coverage_end,
                "windowed": windowed,
                "words": [{"w": w.text, "s": w.s, "e": w.e, "id": w.id, "speaker": w.speaker} for w in selected],
                "source_preview_url": store.sign_source_preview(row["source_key"], MEDIA_LINK_SECONDS),
            })
        except (ValueError, UnicodeError):
            raise StorageUnavailable from None
    response.headers["Cache-Control"] = "no-store"
    return transcript


@router.get("/{job_id}/clips", response_model=list[Clip])
def list_clips(workspace_id: UUID, job_id: UUID, response: Response, user_id: UserId, conn: Database, store: Storage):
    _get_job(conn, workspace_id, job_id, user_id)
    response.headers["Cache-Control"] = "no-store"
    return _clip_cards(artifacts.list_for_member(conn, workspace_id, job_id, user_id), store)


@router.post("/{job_id}/clip-choices", status_code=204)
def record_clip_choices(workspace_id: UUID, job_id: UUID,
                        choices: Annotated[list[ClipChoice], Field(min_length=1, max_length=20)],
                        user_id: UserId, conn: Database):
    metadata = artifacts.choice_metadata(conn, workspace_id, job_id, user_id,
                                         sorted({choice.clip_id for choice in choices}))
    if any(choice.clip_id not in metadata for choice in choices):
        raise HTTPException(404, "Clip not found.")
    if any(choice.media_revision != metadata[choice.clip_id]["media_revision"] for choice in choices):
        raise HTTPException(409, "Clip media has changed.")
    events = [choice.model_dump() | {"filters": choice.filters.model_dump(exclude_none=True)} for choice in choices]
    artifacts.record_choices(conn, workspace_id, job_id, user_id, events, metadata)
    return Response(status_code=204)


@router.delete("/{job_id}")
def delete_video(workspace_id: UUID, job_id: UUID, user_id: UserId, conn: Database, response: Response):
    member = workspaces.get_for_user(conn, workspace_id, user_id)
    if member is None or member["role"] != "owner":
        raise HTTPException(404, "Video not found.")
    jobs.lock_admission(conn, workspace_id)
    job = jobs.for_member(conn, workspace_id, job_id, user_id, lock=True, include_deleted=True)
    if job is None:
        raise HTTPException(404, "Video not found.")
    refusal = delete_refusal(job)
    if refusal is not None:
        raise HTTPException(409 if refusal.startswith("Wait") else 404, refusal)
    if remakes.active_for_job(conn, job_id):
        raise HTTPException(409, "Wait for processing to finish before deleting this video.")
    jobs.hide(conn, workspace_id, job_id)
    response.headers["Cache-Control"] = "no-store"
    return {"deleted": True}


def jobs_api_validate(ids):
    """Refuse a malformed batch before anything is deleted."""
    try:
        return bulk_api.validate(ids)
    except bulk_api.BulkError as refusal:
        raise HTTPException(422, str(refusal)) from None


@router.post("/bulk/duplicate", response_model=dict)
def bulk_duplicate(workspace_id: UUID, body: BulkDelete, request: Request, background: BackgroundTasks,
                   user_id: UserId, conn: Database, response: Response):
    """Re-run exactly the project ids given, with their original recipe.

    Scoped to exact ids like the other bulk actions: a duplicate must never widen to "everything the current filter
    matches", because each one costs real render work.
    """
    member = workspaces.get_for_user(conn, workspace_id, user_id)
    if member is None:
        raise HTTPException(404, "Video not found.")
    response.headers["Cache-Control"] = "no-store"
    created: list[str] = []

    def copy_one(item: str):
        try:
            job_id = UUID(item)
        except ValueError:
            raise ValueError("Not an id.") from None
        original = jobs.for_member(conn, workspace_id, job_id, user_id)
        if original is None:
            raise ValueError("Video not found.")
        if original["status"] in ("queued", "running"):
            raise ValueError("Wait for processing to finish before duplicating this video.")
        submission = duplicate_request(original)
        job = jobs.create(conn, workspace_id, UUID(submission["source_id"]), user_id,
                          str(uuid4()), original["source_seconds"],
                          creator_id=submission["creator_id"], clip_options=submission["options"])
        created.append(str(job["id"]))
        dispatch = getattr(request.app.state, "acquire_dispatch", None)
        if dispatch is not None:
            background.add_task(_notify, dispatch, job["id"], job["attempt_id"])

    try:
        # Checked before anything is created: a batch that fails halfway has already started renders.
        duplicate_guard(body.ids, confirmed=body.confirmed)
        result = bulk_api.run(bulk_api.validate(body.ids), copy_one)
    except (bulk_api.BulkError, ValueError) as refusal:
        raise HTTPException(422, str(refusal)) from None
    result["created"] = created
    return result


@router.post("/bulk/delete", response_model=dict)
def bulk_delete(workspace_id: UUID, body: BulkDelete, user_id: UserId, conn: Database, response: Response):
    """Delete exactly the project ids given.

    A POST rather than a DELETE with a body, because a body on DELETE is inconsistently handled by intermediaries and
    this is a destructive action that must not be silently dropped.

    The per-id action reuses the single-delete rules through the same store call, so authorisation and the
    "wait for processing" guard cannot drift between the one-at-a-time and the batch paths.
    """
    member = workspaces.get_for_user(conn, workspace_id, user_id)
    if member is None or member["role"] != "owner":
        raise HTTPException(404, "Video not found.")
    response.headers["Cache-Control"] = "no-store"

    def remove_one(item: str):
        try:
            job_id = UUID(item)
        except ValueError:
            raise ValueError("Not an id.") from None
        jobs.lock_admission(conn, workspace_id)
        job = jobs.for_member(conn, workspace_id, job_id, user_id, lock=True, include_deleted=True)
        if job is None:
            raise ValueError("Video not found.")
        refusal = delete_refusal(job)
        if refusal is not None:
            raise ValueError(refusal)
        if remakes.active_for_job(conn, job_id):
            raise ValueError("Wait for processing to finish before deleting this video.")
        jobs.hide(conn, workspace_id, job_id)

    try:
        results = bulk_api.run(jobs_api_validate(body.ids), remove_one)
    except bulk_api.BulkError as refusal:
        raise HTTPException(422, str(refusal)) from None
    return results


class ShareBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    days: int = 7


@router.post("/{job_id}/clips/{clip_id}/share", response_model=dict, status_code=201)
def share_clip(workspace_id: UUID, job_id: UUID, clip_id: str, body: ShareBody, user_id: UserId,
               conn: Database, response: Response):
    """Issue a share link for one clip.

    The plaintext token is returned **once**, here. Only its hash is stored, so a later leak of the table exposes no
    usable link, and the token cannot be read back — a new share has to be issued instead (Goals.md G2.1).
    """
    _get_job(conn, workspace_id, job_id, user_id)
    if not any(row["id"] == clip_id for row in artifacts.list_for_member(conn, workspace_id, job_id, user_id)):
        raise HTTPException(404, "Clip not found.")
    try:
        record, token = share_api.issue(str(workspace_id), str(job_id), clip_id, days=body.days)
    except ValueError as refusal:
        raise HTTPException(422, str(refusal)) from None
    conn.execute(
        """INSERT INTO xoclip.clip_shares (token_hash, workspace_id, job_id, clip_id, created_at, expires_at)
           VALUES (%s, %s, %s, %s, %s, %s)""",
        (record["token_hash"], workspace_id, job_id, clip_id, record["created_at"], record["expires_at"]),
    )
    response.headers["Cache-Control"] = "no-store"
    return {"token": token, "expires_at": record["expires_at"].isoformat()}


@router.delete("/{job_id}/clips/{clip_id}/share", response_model=dict)
def unshare_clip(workspace_id: UUID, job_id: UUID, clip_id: str, user_id: UserId, conn: Database,
                 response: Response, token: str):
    """Revoke one share by its token.

    Revocation wins even before expiry, so "revoke" is never advisory. The row is matched by hash, so the caller must
    still hold the token — a revoked link cannot be resurrected by a stranger who guesses a path.
    """
    _get_job(conn, workspace_id, job_id, user_id)
    updated = conn.execute(
        """UPDATE xoclip.clip_shares SET revoked_at = clock_timestamp()
           WHERE token_hash = %s AND workspace_id = %s AND job_id = %s AND clip_id = %s
             AND revoked_at IS NULL RETURNING token_hash""",
        (share_api.token_hash(token), workspace_id, job_id, clip_id),
    ).fetchone()
    response.headers["Cache-Control"] = "no-store"
    if updated is None:
        raise HTTPException(404, "That share link is not active.")
    return {"revoked": True}


@router.delete("/{job_id}/clips/{clip_id}")
def delete_clip(workspace_id: UUID, job_id: UUID, clip_id: str, user_id: UserId, conn: Database, response: Response):
    member = workspaces.get_for_user(conn, workspace_id, user_id)
    if member is None or member["role"] != "owner":
        raise HTTPException(404, "Clip not found.")
    _get_job(conn, workspace_id, job_id, user_id)
    jobs.lock_admission(conn, workspace_id)
    clip = artifacts.get_for_member(conn, workspace_id, job_id, user_id, clip_id)
    if clip is not None:
        if remakes.active_for_clip(conn, clip["attempt_id"], clip_id):
            raise HTTPException(409, "Wait for the current remake before deleting this clip.")
        artifacts.hide(conn, workspace_id, job_id, clip["attempt_id"], clip_id)
    response.headers["Cache-Control"] = "no-store"
    return {"deleted": True}


@router.patch("/{job_id}/clips/{clip_id}/details", response_model=ClipDetails)
def save_clip_details(workspace_id: UUID, job_id: UUID, clip_id: str, details: ClipDetails,
                      response: Response, user_id: UserId, conn: Database):
    _get_job(conn, workspace_id, job_id, user_id)
    jobs.lock_admission(conn, workspace_id)
    clip = artifacts.get_for_member(conn, workspace_id, job_id, user_id, clip_id)
    if clip is None:
        raise HTTPException(404, "Clip not found.")
    if remakes.active_for_clip(conn, clip["attempt_id"], clip_id):
        raise HTTPException(409, "Wait for the current remake before saving details.")
    saved = artifacts.update_details(conn, clip["attempt_id"], clip_id, details.title, details.description)
    if saved is None:
        raise HTTPException(404, "Clip not found.")
    response.headers["Cache-Control"] = "no-store"
    return saved


@router.get("/{job_id}/clips/{clip_id}/links", response_model=ClipLinks)
def clip_links(workspace_id: UUID, job_id: UUID, clip_id: str, response: Response,
               user_id: UserId, conn: Database, store: Storage):
    clip = artifacts.get_for_member(conn, workspace_id, job_id, user_id, clip_id)
    if clip is None:
        raise HTTPException(404, "Clip not found.")
    key = clip["object_key"]
    with measure("signing"):
        preview = store.sign_artifact(key, clip_id, download=False, expires=MEDIA_LINK_SECONDS)
        download = store.sign_artifact(key, clip_id, download=True, expires=MEDIA_LINK_SECONDS)
    response.headers["Cache-Control"] = "no-store"
    emit("clip.links_issued", job_id=job_id, attempt_id=clip["attempt_id"], component="api", clip_id=clip_id)
    return {"preview_url": preview, "download_url": download, "expires_in": MEDIA_LINK_SECONDS}
