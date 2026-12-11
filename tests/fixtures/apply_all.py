"""Apply every migration to a throwaway database so the API can run against a current schema."""
import sys
from pathlib import Path
import psycopg

DSN = sys.argv[1]
files = sorted(Path("/src/saas/data/migrations").glob("*.sql"))
with psycopg.connect(DSN, autocommit=True) as conn:
    for role in ("xoclip_stage_api", "xoclip_stage_worker"):
        conn.execute(f"DO $$BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='{role}') "
                     f"THEN CREATE ROLE {role} NOLOGIN; END IF; END$$;")
    conn.execute("DROP SCHEMA IF EXISTS xoclip CASCADE")
    for path in files:
        conn.execute(path.read_text(encoding="utf-8"))
    n = conn.execute("SELECT count(*) FROM information_schema.tables WHERE table_schema='xoclip'").fetchone()[0]
    print(f"applied {len(files)} migrations; {n} tables")
