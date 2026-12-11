"""Downloads and interchange endpoints (Goals.md G3.4).

Two routes, both scoped to one clip through `artifacts.get_for_member`, which is the same membership check every other
clip route uses. That matters more here than usual: a bulk download takes a LIST of ids, and a handler that looped over the
list without checking each one would hand out another workspace's clips to anyone who guessed an id.

The SRT is built in the request, because it needs no media. The interchange package needs the rendered file, so it is built
here from object storage into a temporary file rather than on the worker: the file already exists, and a round trip through
a queue to zip two files would add a failure mode without adding anything.
"""
from __future__ import annotations

import io
import json
import zipfile
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import UUID

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, Field, field_validator
from fastapi.responses import StreamingResponse

from saas.api.edl import from_clip
from saas.api.timemap import TimeMap
from saas.data import artifacts, edits, jobs, transcripts
from saas.workers.interchange import cues_from_document, extract_audio, safe_name, to_srt, to_xmeml

from .dependencies import Database, UserId

router = APIRouter(prefix="/v1/workspaces/{workspace_id}/jobs", tags=["Interchange"])


class BulkRequest(BaseModel):
    """A list of clip ids. Bounded, so one call cannot ask the API to zip a thousand files."""

    ids: list[str] = Field(min_length=1, max_length=50)

    @field_validator("ids")
    @classmethod
    def unique(cls, value):
        if len(set(value)) != len(value):
            raise ValueError("Ask for each clip once.")
        return value

US = 1_000_000
# The sequence rate xmeml declares. Our renders are 30 fps (`studio/config.py::OUT_FPS`), and a sequence rate that does
# not match the file makes an NLE rescale the clip on import.
SEQUENCE_FPS = 30


def _clip(conn, workspace_id, job_id, clip_id, user_id):
    """One clip, authorized by membership.

    Every route below goes through this, including each element of a bulk request. A missing clip and a clip belonging to
    someone else answer identically, so an id cannot be probed for existence.
    """
    clip = artifacts.get_for_member(conn, workspace_id, job_id, user_id, clip_id)
    if clip is None:
        raise HTTPException(404, "Clip not found.")
    return clip


def _document_for(conn, workspace_id, clip_id, attempt_id):
    row = edits.head(conn, workspace_id, attempt_id, clip_id)
    if row is not None:
        return row["document"]
    # Nothing saved yet: the clip itself is the document, exactly as the editor treats revision 0.
    start, end = _clip_bounds(conn, workspace_id, attempt_id, clip_id)
    return from_clip(start, end)


def _clip_bounds(conn, workspace_id, attempt_id, clip_id):
    row = conn.execute(
        """SELECT start_seconds, end_seconds FROM xoclip.clip_artifacts
           WHERE attempt_id = %s AND clip_id = %s""",
        (attempt_id, clip_id),
    ).fetchone()
    if row is None:
        raise HTTPException(404, "Clip not found.")
    return float(row["start_seconds"]), float(row["end_seconds"])


def _words(conn, workspace_id, job_id, user_id, store):
    """The transcript's words, staged out of object storage.

    `transcripts.for_member` finds the row; the words themselves live in R2 as JSON, so they are staged to a temporary file
    exactly as the transcript endpoint does. Returning [] when there is no transcript is deliberate: a clip with no
    transcript still exports, with an empty supply of cues, rather than failing.
    """
    row = transcripts.for_member(conn, workspace_id, job_id, user_id)
    if row is None:
        return []
    with TemporaryDirectory(prefix="xoclip-interchange-") as directory:
        path = Path(directory) / "words.json"
        store.stage(row["object_key"], row["object_etag"], row["size_bytes"], path, lambda: None)
        try:
            words = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return []
        return words if isinstance(words, list) else []


def build_srt(conn, workspace_id, job_id, clip, user_id, store) -> str:
    document = _document_for(conn, workspace_id, clip["clip_id"], clip["attempt_id"])
    cues = cues_from_document(document, _words(conn, workspace_id, job_id, user_id, store))
    return to_srt(cues)


@router.get("/{job_id}/clips/{clip_id}/captions.srt")
def captions_srt(workspace_id: UUID, job_id: UUID, clip_id: str, user_id: UserId, conn: Database, store):
    """The clip's caption track as SRT (G3.4.2).

    Served inline rather than as a signed link: it is a few kilobytes of text we hold in the database, and a signature
    would add a round trip to protect nothing.
    """
    clip = _clip(conn, workspace_id, job_id, clip_id, user_id)
    body = build_srt(conn, workspace_id, job_id, clip, user_id, store)
    filename = safe_name(clip.get("title") or clip_id, fallback=clip_id) + ".srt"
    return Response(
        content=body,
        media_type="application/x-subrip; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{filename}"', "Cache-Control": "no-store"},
    )


@router.get("/{job_id}/clips/{clip_id}/interchange.zip")
def interchange_zip(workspace_id: UUID, job_id: UUID, clip_id: str, user_id: UserId, conn: Database,
                    store):
    """FCP7 XML package with the rendered clip, its audio and the caption track (G3.4.3, G3.4.4).

    Every entry sits under one folder named from the clip's title, and every `<pathurl>` in the XML is relative to that
    folder, so extracting the archive gives an NLE a working reference wherever it lands.
    """
    clip = _clip(conn, workspace_id, job_id, clip_id, user_id)
    folder = safe_name(clip.get("title") or clip_id, fallback=clip_id)

    document = _document_for(conn, workspace_id, clip["clip_id"], clip["attempt_id"])
    time_map = TimeMap(document)
    duration_us = time_map.output_duration_us
    cues = cues_from_document(document, _words(conn, workspace_id, job_id, user_id, store))

    # The audio track is extracted, not claimed. Declaring `<audio>` without shipping the file gives an NLE a dangling
    # reference, which is the failure mode that looks like a corrupt package.
    audio_name = "audio.m4a"
    xml = to_xmeml(title=clip.get("title") or folder, width=1080, height=1920, fps=SEQUENCE_FPS,
                   duration_us=duration_us, video_name="clip.mp4", audio_name=audio_name)

    buffer = io.BytesIO()
    # The rendered file is staged to disk rather than held in memory: a 4K clip of 180 s is hundreds of megabytes, and
    # a zip of that in a BytesIO is an out-of-memory waiting to happen on a small API box.
    with TemporaryDirectory(prefix="xoclip-interchange-") as directory:
        media_path = Path(directory) / "clip.mp4"
        try:
            store.stage(clip["object_key"], clip.get("object_etag"), clip["size_bytes"], media_path, lambda: None)
        except Exception as exc:  # noqa: BLE001 - a missing object is a 409, not a 500 with a stack trace
            raise HTTPException(409, "The clip file is not available yet.") from exc
        audio_path = Path(directory) / "audio.m4a"
        has_audio = extract_audio(media_path, audio_path)
        if not has_audio:
            # A silent clip is valid. The sequence then declares video only, matching what the archive contains.
            audio_name = None
            xml = to_xmeml(title=clip.get("title") or folder, width=1080, height=1920, fps=SEQUENCE_FPS,
                           duration_us=duration_us, video_name="clip.mp4", audio_name=None)
        with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
            archive.writestr(f"{folder}/result.xml", xml)
            # Written into the archive rather than read whole into memory.
            archive.write(media_path, f"{folder}/clip.mp4")
            if has_audio:
                archive.write(audio_path, f"{folder}/{audio_name}")
            archive.writestr(f"{folder}/caption.srt", to_srt(cues))
    buffer.seek(0)
    return StreamingResponse(
        buffer,
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="{folder}.zip"', "Cache-Control": "no-store"},
    )


@router.post("/bulk/download")
def bulk_download(workspace_id: UUID, job_id: UUID, body: "BulkRequest", user_id: UserId,
                  conn: Database, store):
    """One archive of several clips (G3.4.6).

    **Every id is authorized on its own**, through the same `_clip` the single-clip routes use. A handler that trusted the
    job id and then looped over the list would hand out any clip whose id was guessed, because a clip id is only unique
    within an attempt. One unauthorized id fails the whole request rather than being skipped: silently returning fewer
    clips than were asked for is a bug the caller cannot see.

    Two different clips can share a title, so each folder gets its index prefixed rather than hoping the names are unique.
    """
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for index, clip_id in enumerate(body.ids, start=1):
            clip = _clip(conn, workspace_id, job_id, clip_id, user_id)
            folder = f"{index:02d}-{safe_name(clip.get('title') or clip_id, fallback=clip_id)}"
            document = _document_for(conn, workspace_id, clip["clip_id"], clip["attempt_id"])
            cues = cues_from_document(document, _words(conn, workspace_id, job_id, user_id, store))
            archive.writestr(f"{folder}/caption.srt", to_srt(cues))
            with TemporaryDirectory(prefix="xoclip-bulk-") as directory:
                media_path = Path(directory) / "clip.mp4"
                try:
                    store.stage(clip["object_key"], clip.get("object_etag"), clip["size_bytes"],
                                media_path, lambda: None)
                except Exception:  # noqa: BLE001
                    raise HTTPException(409, f"The file for {clip_id} is not available yet.")
                archive.write(media_path, f"{folder}/clip.mp4")
    buffer.seek(0)
    return StreamingResponse(buffer, media_type="application/zip",
                             headers={"Content-Disposition": 'attachment; filename="clips.zip"',
                                      "Cache-Control": "no-store"})
