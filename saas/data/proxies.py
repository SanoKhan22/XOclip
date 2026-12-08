"""The proxy build queue (Goals.md G3.1.2).

A proxy is derived media, so it gets the same treatment as a remake: a claimable row rather than a fire-and-forget spawn.
Without a row there is no record of a failed build, no way to stop two workers encoding the same window, and no way to
see that a clip has been waiting ten minutes for a proxy that will never arrive.
"""

from __future__ import annotations

from dataclasses import dataclass

LEASE_SECONDS = 900
#: A proxy that has failed this many times is left alone; retrying forever burns the worker for no result.
MAX_ATTEMPTS = 3


@dataclass(frozen=True)
class ProxyClaim:
    workspace_id: str
    attempt_id: str
    clip_id: str
    proxy_key: str
    start_us: int
    end_us: int
    source_key: str
    source_etag: str
    source_size: int
    lease_token: str

    def __post_init__(self):
        # The database has the same CHECK; failing here gives a readable error instead of an IntegrityError.
        if self.end_us <= self.start_us:
            raise ValueError("A proxy window must have a positive length.")

    @property
    def window_seconds(self) -> float:
        return (self.end_us - self.start_us) / 1_000_000


def enqueue(conn, workspace_id, attempt_id, clip_id, proxy_key, start_us, end_us):
    """Queue a build, or do nothing if this exact window is already queued or done.

    DO NOTHING matters: an unconditional update would reset a READY row back to queued, so every editor open would rebuild
    a proxy that already exists.
    """
    return conn.execute(
        """INSERT INTO xoclip.clip_proxies (workspace_id, attempt_id, clip_id, proxy_key, start_us, end_us)
           VALUES (%s, %s, %s, %s, %s, %s)
           ON CONFLICT (workspace_id, proxy_key) DO NOTHING
           RETURNING status""",
        (workspace_id, attempt_id, clip_id, proxy_key, start_us, end_us),
    ).fetchone()


def status(conn, workspace_id, proxy_key):
    return conn.execute(
        """SELECT status, size_bytes, attempts FROM xoclip.clip_proxies
           WHERE workspace_id = %s AND proxy_key = %s""",
        (workspace_id, proxy_key),
    ).fetchone()


def claim(conn, *, workspace_id=None, proxy_key=None, lease_seconds=LEASE_SECONDS):
    """Take one buildable row. Skip anything a live worker holds, and stop retrying a row that keeps failing.

    The row is selected in a CTE first. Postgres does not accept ORDER BY or LIMIT directly on an UPDATE ... FROM, which
    is what the first version did - it failed with a bare `syntax error at or near "ORDER"` at runtime while every unit
    test passed, because the SQL is only invalid when the database parses it.
    """
    return conn.execute(
        """WITH candidate AS (
               SELECT p.workspace_id, p.proxy_key
               FROM xoclip.clip_proxies AS p
               WHERE p.attempts < %s
                 AND (%s::uuid IS NULL OR p.workspace_id = %s::uuid)
                 AND (%s::text IS NULL OR p.proxy_key = %s::text)
                 AND (p.status = 'queued'
                      OR (p.status = 'running' AND p.lease_expires_at < clock_timestamp()))
               ORDER BY p.created_at
               LIMIT 1
               FOR UPDATE OF p SKIP LOCKED
           )
           UPDATE xoclip.clip_proxies AS p
           SET status = 'running', attempts = p.attempts + 1,
               lease_token = gen_random_uuid(),
               lease_expires_at = clock_timestamp() + make_interval(secs => %s),
               updated_at = clock_timestamp()
           FROM candidate AS c
           WHERE p.workspace_id = c.workspace_id AND p.proxy_key = c.proxy_key
           RETURNING p.workspace_id, p.attempt_id, p.clip_id, p.proxy_key, p.start_us, p.end_us,
                     p.lease_token""",
        (MAX_ATTEMPTS, workspace_id, workspace_id, proxy_key, proxy_key, lease_seconds),
    ).fetchone()


def claim_source(conn, workspace_id, attempt_id):
    """The source row for an attempt: the worker needs its key, etag and size to stage it."""
    return conn.execute(
        """SELECT u.object_key AS source_key, u.object_etag AS source_etag, u.size_bytes AS source_size
           FROM xoclip.job_attempts AS a
           JOIN xoclip.jobs AS j ON j.id = a.job_id
           JOIN xoclip.upload_sessions AS u ON u.workspace_id = j.workspace_id AND u.id = j.source_id
           WHERE a.id = %s AND j.workspace_id = %s""",
        (attempt_id, workspace_id),
    ).fetchone()


def complete(conn, workspace_id, proxy_key, size_bytes):
    return conn.execute(
        """UPDATE xoclip.clip_proxies
           SET status = 'ready', size_bytes = %s, lease_token = NULL, lease_expires_at = NULL,
               error_code = NULL, updated_at = clock_timestamp()
           WHERE workspace_id = %s AND proxy_key = %s""",
        (size_bytes, workspace_id, proxy_key),
    ).rowcount


def fail(conn, workspace_id, proxy_key, error_code):
    """Record the failure and release the lease, so a later attempt can retry until MAX_ATTEMPTS."""
    return conn.execute(
        """UPDATE xoclip.clip_proxies
           SET status = CASE WHEN attempts >= %s THEN 'failed' ELSE 'queued' END,
               error_code = %s, lease_token = NULL, lease_expires_at = NULL,
               updated_at = clock_timestamp()
           WHERE workspace_id = %s AND proxy_key = %s""",
        (MAX_ATTEMPTS, error_code, workspace_id, proxy_key),
    ).rowcount


def claimable(conn, limit=10):
    return conn.execute(
        """SELECT proxy_key FROM xoclip.clip_proxies
           WHERE status = 'queued' AND attempts < %s
           ORDER BY created_at LIMIT %s""",
        (MAX_ATTEMPTS, limit),
    ).fetchall()
