"""Request identity and database transaction dependencies."""

import logging
from typing import Annotated
from uuid import UUID

import psycopg
from fastapi import Depends, HTTPException, Request

from saas.data import workspaces

from .auth import current_user

log = logging.getLogger(__name__)


def database(request: Request):
    try:
        with workspaces.open_database(request.app.state.settings.database_url) as conn:
            yield conn
    except psycopg.OperationalError as exc:
        log.warning("Hosted database unavailable (%s)", type(exc).__name__)
        raise HTTPException(503, "Workspace storage is temporarily unavailable.") from None


UserId = Annotated[UUID, Depends(current_user)]
def operator(request: Request, user_id: UserId):
    if request.state.verified_email not in (request.app.state.settings.operator_emails or ()):
        raise HTTPException(403, "An XOclip operator account is required.")
    return user_id


OperatorId = Annotated[UUID, Depends(operator)]
Database = Annotated[psycopg.Connection, Depends(database, scope="function")]
