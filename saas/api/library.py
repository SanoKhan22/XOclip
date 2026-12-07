"""Save hosted videos and published clips to a member's personal library."""

import re
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException, Request, Response
from psycopg.errors import UniqueViolation
from pydantic import BaseModel, ConfigDict

from saas.data import artifacts, jobs, library, workspaces

from . import bulk
from .dependencies import Database, UserId

router = APIRouter(prefix="/v1/workspaces/{workspace_id}", tags=["Library"])
ItemKind = Literal["job", "clip"]
MAX_COLLECTIONS = 100
MAX_COLLECTION_ITEMS = 1000


class CollectionName(BaseModel):
    name: str


class Collection(BaseModel):
    id: UUID
    name: str
    clips: list[str]


class Library(BaseModel):
    favourites: list[str]
    collections: list[Collection]


def _authorize(conn, workspace_id, user_id, response, *, write=False):
    if workspaces.get_for_user(conn, workspace_id, user_id) is None:
        raise HTTPException(404, "Workspace not found.")
    if write:
        library.lock(conn, workspace_id, user_id)
    response.headers["Cache-Control"] = "no-store"


def _collection(conn, workspace_id, user_id, collection_id):
    if library.get_collection(conn, workspace_id, user_id, collection_id) is None:
        raise HTTPException(404, "Collection not found.")


def _name(body):
    name = body.name.strip()
    if not 1 <= len(name) <= 60 or "\x00" in name:
        raise HTTPException(422, "Enter a collection name between 1 and 60 characters.")
    return name


def _reference(kind, item_id):
    job, separator, clip = item_id.partition(".")
    try:
        job_id = UUID(job)
    except ValueError:
        raise HTTPException(422, "Invalid video reference.") from None
    if kind == "job" and not separator:
        return job_id, None
    if kind == "clip" and re.fullmatch(r"[A-Za-z0-9_-]{1,48}", clip):
        return job_id, clip
    raise HTTPException(422, "Invalid saved media reference.")


@router.get("/library", response_model=Library)
def get_library(workspace_id: UUID, user_id: UserId, conn: Database, response: Response):
    _authorize(conn, workspace_id, user_id, response)
    return library.snapshot(conn, workspace_id, user_id)


@router.post("/collections", response_model=Library, status_code=201)
def create(workspace_id: UUID, body: CollectionName, user_id: UserId, conn: Database, response: Response):
    name = _name(body)
    _authorize(conn, workspace_id, user_id, response, write=True)
    state = library.snapshot(conn, workspace_id, user_id)
    if len(state["collections"]) >= MAX_COLLECTIONS:
        raise HTTPException(409, "Delete a collection before creating another.")
    try:
        library.create_collection(conn, workspace_id, user_id, name)
    except UniqueViolation:
        raise HTTPException(409, "A collection with that name already exists.") from None
    return library.snapshot(conn, workspace_id, user_id)


@router.patch("/collections/{collection_id}", response_model=Library)
def rename(workspace_id: UUID, collection_id: UUID, body: CollectionName, user_id: UserId,
           conn: Database, response: Response):
    name = _name(body)
    _authorize(conn, workspace_id, user_id, response, write=True)
    _collection(conn, workspace_id, user_id, collection_id)
    try:
        library.rename_collection(conn, workspace_id, user_id, collection_id, name)
    except UniqueViolation:
        raise HTTPException(409, "A collection with that name already exists.") from None
    return library.snapshot(conn, workspace_id, user_id)


def _run_bulk(ids, action):
    """Turn a rejected batch into a 422 rather than a 500.

    `BulkError` describes a request the caller can fix - an empty list, a duplicate, an oversized batch - so it is a
    client error. Letting it escape surfaced as "Internal Server Error", which tells the caller to retry the one thing
    that will never work.
    """
    try:
        return bulk.run(ids, action)
    except bulk.BulkError as refusal:
        raise HTTPException(422, str(refusal)) from None


class BulkIds(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ids: list[str]


@router.post("/library/bulk/favourite", response_model=dict)
def bulk_favourite(workspace_id: UUID, body: BulkIds, user_id: UserId, conn: Database, response: Response):
    """Favourite exactly the ids given.

    The ids are an explicit bounded list, never a filter: G2.1 requires bulk actions to be scoped to exact ids so a
    selection can never widen into "everything the current filter matches".
    """
    _authorize(conn, workspace_id, user_id, response, write=True)
    response.headers["Cache-Control"] = "no-store"
    return _run_bulk(body.ids, lambda item: _favourite_one(conn, workspace_id, user_id, response, item, True))


@router.post("/library/bulk/unfavourite", response_model=dict)
def bulk_unfavourite(workspace_id: UUID, body: BulkIds, user_id: UserId, conn: Database, response: Response):
    _authorize(conn, workspace_id, user_id, response, write=True)
    response.headers["Cache-Control"] = "no-store"
    return _run_bulk(body.ids, lambda item: _favourite_one(conn, workspace_id, user_id, response, item, False))


def _favourite_one(conn, workspace_id, user_id, response, reference: str, on: bool):
    """One id, through the same helper the single-item route uses.

    Going through `_change_item` rather than writing directly keeps authorization and the reference parsing in one
    place, so a bulk favourite cannot grant something the single route would refuse.
    """
    kind, _, item_id = reference.partition(":")
    if kind not in ("job", "clip") or not item_id:
        raise ValueError("Name an item as job:<id> or clip:<id>.")
    _change_item(workspace_id, kind, item_id, user_id, conn, response, "PUT" if on else "DELETE")


@router.delete("/collections/{collection_id}", response_model=Library)
def delete(workspace_id: UUID, collection_id: UUID, user_id: UserId, conn: Database, response: Response):
    _authorize(conn, workspace_id, user_id, response, write=True)
    _collection(conn, workspace_id, user_id, collection_id)
    library.delete_collection(conn, workspace_id, user_id, collection_id)
    return library.snapshot(conn, workspace_id, user_id)


@router.put("/favourites/{kind}/{item_id}", response_model=Library)
@router.delete("/favourites/{kind}/{item_id}", response_model=Library)
def change_favourite(workspace_id: UUID, kind: ItemKind, item_id: str, user_id: UserId, conn: Database,
                     request: Request, response: Response):
    return _change_item(workspace_id, kind, item_id, user_id, conn, response, request.method)


@router.put("/collections/{collection_id}/items/{kind}/{item_id}", response_model=Library)
@router.delete("/collections/{collection_id}/items/{kind}/{item_id}", response_model=Library)
def change_collection_item(workspace_id: UUID, collection_id: UUID, kind: ItemKind, item_id: str,
                           user_id: UserId, conn: Database, request: Request, response: Response):
    return _change_item(workspace_id, kind, item_id, user_id, conn, response, request.method, collection_id)


def _change_item(workspace_id, kind, item_id, user_id, conn, response, method, collection_id=None):
    _authorize(conn, workspace_id, user_id, response, write=True)
    if collection_id is not None:
        _collection(conn, workspace_id, user_id, collection_id)
    job_id, clip_id = _reference(kind, item_id)
    args = (conn, workspace_id, user_id, collection_id, job_id, clip_id)
    if method == "DELETE":
        library.remove_item(*args)
    else:
        jobs.lock_admission(conn, workspace_id)
        if clip_id is None:
            media = jobs.for_member(conn, workspace_id, job_id, user_id)
        else:
            media = artifacts.get_for_member(conn, workspace_id, job_id, user_id, clip_id)
        if media is None:
            raise HTTPException(404, "Media not found.")
        library.add_item(*args)
    state = library.snapshot(conn, workspace_id, user_id)
    if collection_id is not None and method == "PUT":
        count = next(len(item["clips"]) for item in state["collections"] if item["id"] == collection_id)
        if count > MAX_COLLECTION_ITEMS:
            raise HTTPException(409, "Remove an item before adding more to this collection.")
    return state
