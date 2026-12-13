"""The clip edit API (Goals.md G2.3.4-G2.3.7).

Four routes, all under the existing workspace/job/clip namespace:

    GET    .../edit                 the head revision (0 synthesised when nothing is saved)
    PUT    .../edit                 append a revision, given the base it was made from
    GET    .../edit/revisions       the history, newest first
    POST   .../edit/checkpoints     name a revision
    POST   .../edit/restore         append a revision equal to an older one

Saving renders nothing. That is the entire point of the slice: before this, changing a caption re-rendered the clip on
Modal, so an edit cost money and minutes. Export is G3.3 and is the only thing that should ever render.

Concurrency is optimistic with an advisory lock underneath. `base_revision` catches a stale tab; the lock makes the
race between two simultaneous saves resolve into one winner and one clean 409, instead of a raw duplicate-key error.

Idempotency is by `mutation_id`. A timed-out save is retried with the same id and returns the revision it already
produced; the same id with a different body is refused, because that is a client bug rather than a retry.
"""
from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, HTTPException, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from saas.data import artifacts, edits, jobs, workspaces

from .dependencies import Database, UserId
from .edl import EdlDocument, EdlError, from_clip, hash_document

CLIP_EDIT = "/jobs/{job_id}/clips/{clip_id}/edit"

router = APIRouter(prefix="/v1/workspaces/{workspace_id}", tags=["Edits"])


class RevisionBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # The revision the client edited from. 0 means "nothing saved yet", which is what revision 0 represents.
    base_revision: int = Field(ge=0)
    mutation_id: UUID
    document: dict
    label: str | None = Field(default=None, max_length=60)


class CheckpointBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    revision: int = Field(ge=1)
    label: str = Field(min_length=1, max_length=60)


class RestoreBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    revision: int = Field(ge=1)
    mutation_id: UUID


def _clip(conn, workspace_id, job_id, user_id, clip_id):
    if workspaces.get_for_user(conn, workspace_id, user_id) is None:
        raise HTTPException(404, "Workspace not found.")
    # Two queries over the same rows disagree about names: `list_for_member` aliases `start_seconds` to `start` and
    # omits `attempt_id`, while `get_for_member` returns the raw columns. Both mismatches showed up only as a KeyError on
    # a deployed call, so the raw row is normalised here once rather than at each use.
    row = artifacts.get_for_member(conn, workspace_id, job_id, user_id, clip_id)
    if row is None:
        raise HTTPException(404, "Clip not found.")
    # `hook` is carried too. It is the artifact's heading and the ONLY thing `from_clip` can seed revision 0 from, so
    # leaving it out here silently produced `document.hook: null` for every unedited clip: the heading showed on the card
    # (which reads the artifact) and nowhere in the editor (which reads the document), and the first save wrote the
    # absence back. The row already has it - `get_for_member` selects `clips.*` - so this is plumbing, not a query change.
    return {
        "attempt_id": row["attempt_id"],
        "start": row.get("start", row.get("start_seconds")),
        "end": row.get("end", row.get("end_seconds")),
        "hook": row.get("hook"),
    }


def _view(row, *, synthesised=False) -> dict:
    return {
        "revision": row["revision"],
        "parent_revision": row["parent_revision"],
        "document": row["document"],
        "content_hash": row["content_hash"],
        "label": row["label"],
        # True when this revision was derived from the clip rather than stored, so a client does not offer to restore
        # something that does not exist in history.
        "synthesised": synthesised,
    }


@router.get(CLIP_EDIT, response_model=dict)
def read_edit(workspace_id: UUID, job_id: UUID, clip_id: str, user_id: UserId, conn: Database,
              response: Response):
    """The head the editor opens.

    Revision 0 is derived from the clip when nothing is saved yet, never stored. That means a clip is editable the
    moment it exists and the first save is an ordinary revision rather than a special case.
    """
    clip = _clip(conn, workspace_id, job_id, user_id, clip_id)
    response.headers["Cache-Control"] = "no-store"
    row = edits.head(conn, workspace_id, clip["attempt_id"], clip_id)
    if row is not None:
        return _view(row)
    # `clip["hook"]` is the artifact's heading - the only place it existed before the document had one. Passing it in
    # means revision 0 already shows the hook in the canvas preview and carries it into the first export, instead of the
    # heading vanishing the moment the dialog switches off the rendered file.
    derived = from_clip(clip["start"], clip["end"], hook=clip.get("hook"))
    return {"revision": 0, "parent_revision": None, "document": derived,
            "content_hash": hash_document(derived), "label": None, "synthesised": True}


@router.put(CLIP_EDIT, response_model=dict, status_code=201)
def save_edit(workspace_id: UUID, job_id: UUID, clip_id: str, body: RevisionBody, user_id: UserId,
              conn: Database, response: Response):
    clip = _clip(conn, workspace_id, job_id, user_id, clip_id)
    response.headers["Cache-Control"] = "no-store"
    try:
        document = EdlDocument.validate(body.document)
    except EdlError as refusal:
        raise HTTPException(422, str(refusal)) from None
    digest = hash_document(document)
    attempt_id = clip["attempt_id"]

    # A retry of a write that already landed. Checked BEFORE the base-revision test, because the reply to a timeout is
    # "the same revision", not "your base is stale".
    existing = edits.by_mutation(conn, workspace_id, body.mutation_id)
    if existing is not None:
        if existing["content_hash"] != digest:
            raise HTTPException(422, "That mutation already saved a different edit.")
        if (existing["attempt_id"], existing["clip_id"]) != (attempt_id, clip_id):
            raise HTTPException(422, "That mutation belongs to a different clip.")

    edits.lock_clip(conn, attempt_id, clip_id)
    head = edits.head(conn, workspace_id, attempt_id, clip_id)
    head_revision = head["revision"] if head is not None else 0
    decision = edits.decide_save(
        head_revision=head_revision,
        head_hash=head["content_hash"] if head is not None else None,
        base_revision=body.base_revision,
        digest=digest,
        replayed={"revision": existing["revision"], "content_hash": existing["content_hash"]}
        if existing is not None else None,
    )

    if decision.action == "replay":
        return _view(existing)

    if decision.action == "conflict":
        # 409 with the current head, so the client can reconcile without a second round trip.
        #
        # FastAPI wraps whatever is passed to HTTPException in its own {"detail": ...} envelope, so passing a dict here
        # produced detail.head and left a client reading body.head with nothing - measured on the deployed endpoint.
        # A JSONResponse keeps `head` at the top level where the client looks.
        return JSONResponse(status_code=409, content={
            "detail": "This clip changed since you opened it.",
            "head": _view(head) if head is not None else None,
        })

    if decision.action == "unchanged":
        # NOTHING TO STORE, AND THIS IS WHERE THE MONEY WAS GOING. Every save used to insert a revision, and the export
        # dedupe keys on `(flat edit, edit_revision)` - so pressing Export twice with no change produced two revisions,
        # the dedupe saw two identities, and the second press paid for a second Modal render of an identical file.
        #
        # 200, not 201: nothing was created. The client reads the revision from the body and exports THAT, which is what
        # lets it reuse the file already rendered from it.
        response.status_code = 200
        view = _view(head)
        view["unchanged"] = True
        view["reason"] = decision.reason
        return view

    saved = edits.insert(conn, workspace_id, attempt_id, clip_id, revision=decision.revision,
                         parent_revision=head_revision, document=document, content_hash=digest,
                         mutation_id=body.mutation_id, label=body.label, created_by=user_id)
    return _view(saved)


@router.get(CLIP_EDIT + "/revisions", response_model=list[dict])
def list_edits(workspace_id: UUID, job_id: UUID, clip_id: str, user_id: UserId, conn: Database,
               response: Response):
    clip = _clip(conn, workspace_id, job_id, user_id, clip_id)
    response.headers["Cache-Control"] = "no-store"
    return [_view(row) for row in edits.revisions(conn, workspace_id, clip["attempt_id"], clip_id)]


@router.post(CLIP_EDIT + "/checkpoints", response_model=dict, status_code=201)
def checkpoint(workspace_id: UUID, job_id: UUID, clip_id: str, body: CheckpointBody, user_id: UserId,
               conn: Database, response: Response):
    """Name a revision, so it can be found later without remembering its number."""
    clip = _clip(conn, workspace_id, job_id, user_id, clip_id)
    response.headers["Cache-Control"] = "no-store"
    attempt_id = clip["attempt_id"]
    source = edits.by_revision(conn, workspace_id, attempt_id, clip_id, body.revision)
    if source is None:
        raise HTTPException(404, "That revision does not exist.")
    # A checkpoint is a NEW revision carrying the same document and a label. Rewriting the old row's label would mutate
    # history, which the append-only grant forbids and the contract explicitly rules out.
    edits.lock_clip(conn, attempt_id, clip_id)
    head = edits.head(conn, workspace_id, attempt_id, clip_id)
    made = edits.insert(conn, workspace_id, attempt_id, clip_id, revision=head["revision"] + 1,
                        parent_revision=head["revision"], document=source["document"],
                        content_hash=source["content_hash"], mutation_id=_mutation(), label=body.label,
                        created_by=user_id)
    return _view(made)


@router.post(CLIP_EDIT + "/restore", response_model=dict, status_code=201)
def restore(workspace_id: UUID, job_id: UUID, clip_id: str, body: RestoreBody, user_id: UserId,
            conn: Database, response: Response):
    """Go back to an older revision by appending a copy of it.

    History is never rewritten: revision 7 whose document equals revision 3 is the honest record of "they went back".
    """
    clip = _clip(conn, workspace_id, job_id, user_id, clip_id)
    response.headers["Cache-Control"] = "no-store"
    attempt_id = clip["attempt_id"]
    target = edits.by_revision(conn, workspace_id, attempt_id, clip_id, body.revision)
    if target is None:
        raise HTTPException(404, "That revision does not exist.")
    existing = edits.by_mutation(conn, workspace_id, body.mutation_id)
    if existing is not None:
        return _view(existing)
    edits.lock_clip(conn, attempt_id, clip_id)
    head = edits.head(conn, workspace_id, attempt_id, clip_id)
    made = edits.insert(conn, workspace_id, attempt_id, clip_id, revision=head["revision"] + 1,
                        parent_revision=head["revision"], document=target["document"],
                        content_hash=target["content_hash"], mutation_id=body.mutation_id,
                        label=f"restored from {body.revision}", created_by=user_id)
    return _view(made)


def _mutation() -> UUID:
    from uuid import uuid4
    return uuid4()
