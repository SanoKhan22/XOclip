"""Application-side connection limits for the hosted API."""

from contextlib import contextmanager

from psycopg import Connection
from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool

from . import trace
from .timing import measure


class TimedConnection(Connection):
    def execute(self, *args, **kwargs):
        # Keep the aggregate `sql` total for compatibility, and add a per-shape label so a slow
        # statement can be identified. The label is derived from the shape only -- never the text
        # with its parameters, which would put user content into a metric name.
        with measure("sql"):
            with trace.record_statement(args[0] if args and isinstance(args[0], str) else ""):
                return super().execute(*args, **kwargs)


def make_pool(settings, *, size: int, name: str, warm: bool):
    return ConnectionPool(
        settings.database_url, connection_class=TimedConnection,
        kwargs={"row_factory": dict_row, "connect_timeout": 5,
                **({"prepare_threshold": None} if settings.transaction_pooler else {})},
        min_size=int(warm), max_size=size, timeout=1.0, max_waiting=8, open=False, name=name,
    )


@contextmanager
def pooled_transaction(pool):
    with measure("db_pool"):
        conn = pool.getconn()
    try:
        # Keep the transaction inside FastAPI's function-scoped dependency.
        with conn.transaction():
            yield conn
    finally:
        pool.putconn(conn)
