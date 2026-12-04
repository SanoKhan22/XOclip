"""Request identity and database transaction dependencies."""

import logging
from typing import Annotated
from uuid import UUID

import psycopg
from psycopg_pool import PoolTimeout, TooManyRequests
from fastapi import Depends, HTTPException, Request

from saas.data import workspaces

from .auth import current_user, fresh_user
from .db_pool import pooled_transaction
from .timing import measure

log = logging.getLogger(__name__)


def _database(request: Request, pool):
    try:
        if pool is not None:
            with pooled_transaction(pool) as conn:
                yield conn
        else:
            with measure("db_connect"):
                conn = workspaces.open_database(request.app.state.settings.database_url)
            with conn:
                yield conn
    except (psycopg.OperationalError, PoolTimeout, TooManyRequests) as exc:
        log.warning("Hosted database unavailable (%s)", type(exc).__name__)
        raise HTTPException(503, "Workspace storage is temporarily unavailable.") from None


def database(request: Request):
    yield from _database(request, request.app.state.db_pool)


def upload_database(request: Request):
    yield from _database(request, request.app.state.upload_pool)


UserId = Annotated[UUID, Depends(current_user)]


def operator(request: Request, user_id: Annotated[UUID, Depends(fresh_user)]):
    if request.state.verified_email not in (request.app.state.settings.operator_emails or ()):
        raise HTTPException(403, "An XOclip operator account is required.")
    return user_id


OperatorId = Annotated[UUID, Depends(operator)]
Database = Annotated[psycopg.Connection, Depends(database, scope="function")]

UploadDatabase = Annotated[psycopg.Connection, Depends(upload_database, scope="function")]
