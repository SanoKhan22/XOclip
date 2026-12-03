"""Hosted operations available only to explicitly configured operators."""

from datetime import datetime
import logging
from uuid import UUID

from fastapi import APIRouter, BackgroundTasks, HTTPException, Request, Response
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


class RecordedAIStatus(BaseModel):
    ready: bool
    provider: str
    models: list[str]
    tested_model: str | None = None


class RecordedAIModels(BaseModel):
    models: list[str]


def _recorded_ai(request: Request, response: Response, *, test: bool = False,
                 discover: bool = False) -> RecordedAIStatus:
    response.headers["Cache-Control"] = "no-store"
    check = request.app.state.recorded_ai
    if check is None:
        raise HTTPException(503, "The recorded AI worker is unavailable.")
    try:
        status = RecordedAIStatus.model_validate(check(test, discover))
    except Exception as error:
        log.warning("Recorded AI diagnostic failed (%s)", type(error).__name__)
        detail = "Couldn’t find models from the configured provider." if discover else "Couldn’t check the recorded AI worker. Try again."
        raise HTTPException(503, detail) from None
    if (test or discover) and not status.ready:
        raise HTTPException(409, "Connect a provider to the recorded worker first.")
    return status


@router.get("/recorded-ai", response_model=RecordedAIStatus)
def recorded_ai_status(request: Request, response: Response, _operator: OperatorId):
    return _recorded_ai(request, response)


@router.post("/recorded-ai/test", response_model=RecordedAIStatus)
def test_recorded_ai(request: Request, response: Response, _operator: OperatorId):
    return _recorded_ai(request, response, test=True)


@router.get("/recorded-ai/models", response_model=RecordedAIModels)
def recorded_ai_models(request: Request, response: Response, _operator: OperatorId):
    return RecordedAIModels(models=_recorded_ai(request, response, discover=True).models)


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
