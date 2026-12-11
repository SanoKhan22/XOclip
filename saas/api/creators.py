"""Manage hosted creator profiles in an authorized workspace."""

from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, ValidationError, model_validator

from saas.data import creators, workspaces

from .dependencies import Database, UserId

router = APIRouter(prefix="/v1/workspaces/{workspace_id}/creators", tags=["Creators"])
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100, pattern=r"^[^\x00]+$")]


class ClipDefaults(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    captions: bool = True
    # See `remake.ClipEdit.style`: the keys come from the engine, not from a copy of its table.
    style: str = "bounce"
    layout: Literal["blur", "zoom", "crop", "gameplay"] = "blur"
    min_len: int = Field(default=15, ge=5, le=120)
    max_len: int = Field(default=60, ge=10, le=180)
    max_clips: int = Field(default=6, ge=1, le=20)
    # A time window inside the source. `studio/recorded.py` already honours these, but `extra="forbid"` meant a
    # client could not send them, so the dashboard's range could not reach the worker (Goals.md G1.3 step 7).
    range_start: int | None = Field(default=None, ge=0)
    range_end: int | None = Field(default=None, ge=1)
    # The renderer produces one vertical output today. Accepting another ratio would promise a shape it cannot
    # make, so the option is a constant rather than free text.
    aspect: Literal["9:16"] = "9:16"
    # "new" cuts for the first time; "reclip" asks for another selection pass over the same source.
    version_mode: Literal["new", "reclip"] = "new"
    # G1.3 asks for the three paths to be explicit settings rather than an implied behaviour.
    #   basic     - transcribe, ask the model, cut. What XOclip does today.
    #   visual    - let selection consider the picture, not only the words.
    #   edit_only - cut again from a saved selection; no new curation pass.
    # `basic` is the default so an existing client that sends nothing keeps today's result.
    mode: Literal["basic", "visual", "edit_only"] = "basic"
    # Which recipe this is. Bumped when a default changes, so a job can be read back against the rules that
    # actually made it rather than against whatever today's defaults happen to be.
    recipe_version: int = Field(default=1, ge=1)
    # Today the worker only *detects* the spoken language from YouTube captions. Accepting it as a setting lets
    # a creator correct detection, or supply one when the source has no captions to detect from.
    caption_language: str | None = Field(default=None, max_length=12)

    @model_validator(mode="after")
    def check_range(self):
        if self.min_len >= self.max_len:
            raise ValueError("Minimum clip length must be shorter than maximum clip length.")
        if self.range_start is not None and self.range_end is not None and self.range_start >= self.range_end:
            raise ValueError("The end of the range must come after its start.")
        return self


class NewCreator(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Name
    defaults: ClipDefaults = Field(default_factory=ClipDefaults)


class TwitchChannel(BaseModel):
    id: str
    login: str


class Creator(NewCreator):
    id: UUID
    twitch_channel: TwitchChannel | None = None


class CreatorPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Name | None = None
    defaults: dict[str, bool | str | int] = Field(default_factory=dict)


def authorize(conn, workspace_id, user_id, response, *, write=False):
    member = workspaces.get_for_user(conn, workspace_id, user_id)
    if member is None:
        raise HTTPException(404, "Workspace not found.")
    if write and member["role"] != "owner":
        raise HTTPException(403, "Only workspace owners can edit creator profiles.")
    response.headers["Cache-Control"] = "no-store"


def find(conn, workspace_id, creator_id, *, lock=False):
    profile = creators.get(conn, workspace_id, creator_id, lock=lock)
    if profile is None:
        raise HTTPException(404, "Creator not found.")
    return profile


@router.get("", response_model=list[Creator])
def list_creators(workspace_id: UUID, user_id: UserId, conn: Database, response: Response):
    authorize(conn, workspace_id, user_id, response)
    return creators.list_profiles(conn, workspace_id)


@router.post("", response_model=Creator, status_code=201)
def create(workspace_id: UUID, body: NewCreator, user_id: UserId, conn: Database, response: Response):
    authorize(conn, workspace_id, user_id, response, write=True)
    return creators.create(conn, workspace_id, body.name, body.defaults.model_dump())


@router.get("/{creator_id}", response_model=Creator)
def read(workspace_id: UUID, creator_id: UUID, user_id: UserId, conn: Database, response: Response):
    authorize(conn, workspace_id, user_id, response)
    return find(conn, workspace_id, creator_id)


@router.patch("/{creator_id}", response_model=Creator)
def update(workspace_id: UUID, creator_id: UUID, body: CreatorPatch, user_id: UserId, conn: Database, response: Response):
    authorize(conn, workspace_id, user_id, response, write=True)
    current = find(conn, workspace_id, creator_id, lock=True)
    try:
        defaults = ClipDefaults.model_validate(current["defaults"] | body.defaults)
    except ValidationError:
        raise HTTPException(422, "Invalid clip defaults. Verify the clip lengths, count, layout and captions.") from None
    return creators.update(conn, workspace_id, creator_id, body.name or current["name"], defaults.model_dump())
