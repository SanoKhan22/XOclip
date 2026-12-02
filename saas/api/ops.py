"""Hosted operations available only to explicitly configured operators."""

from datetime import datetime
import logging
from uuid import UUID

from fastapi import APIRouter, BackgroundTasks, HTTPException, Response
from pydantic import BaseModel, StrictBool

from saas.data import ops

from .dependencies import Database, OperatorId

router = APIRouter(prefix="/v1/ops", tags=["Operations"])
log = logging.getLogger(__name__)


class AdmissionChange(BaseModel):
    paused: StrictBool


class Admission(AdmissionChange):
    updated_at: datetime


class Attempt(BaseModel):
    id: UUID
    attempt_no: int
    status: str
    lease_expires_at: datetime | None


class OperatorJob(BaseModel):
    id: UUID
    status: str
    stage: str
    progress: float
    created_at: datetime
    attempts: list[Attempt]


class QueueFailure(BaseModel):
    job_id: UUID
    attempt_id: UUID | None
    stage: str
    category: str | None


class RecordedQueue(BaseModel):
    queued: int
    running: int
    oldest_queued_seconds: int | None
    failures: list[QueueFailure]


@router.get("/queue", response_model=RecordedQueue)
def recorded_queue(response: Response, _operator: OperatorId, conn: Database):
    response.headers["Cache-Control"] = "no-store"
    return ops.recorded_queue(conn)


@router.get("/admission", response_model=Admission)
def admission(response: Response, _operator: OperatorId, conn: Database):
    response.headers["Cache-Control"] = "no-store"
    return ops.admission(conn)


@router.put("/admission", response_model=Admission)
def update_admission(body: AdmissionChange, response: Response, operator: OperatorId,
                     conn: Database, background: BackgroundTasks):
    response.headers["Cache-Control"] = "no-store"
    result = ops.set_admission(conn, body.paused, operator)
    background.add_task(log.warning, "Hosted job admission paused=%s by operator %s", body.paused, operator)
    return result


@router.get("/jobs/{job_id}", response_model=OperatorJob)
def lookup_job(job_id: UUID, response: Response, _operator: OperatorId, conn: Database):
    response.headers["Cache-Control"] = "no-store"
    job = ops.inspect_job(conn, job_id)
    if job is None:
        raise HTTPException(404, "Job not found.")
    return job
