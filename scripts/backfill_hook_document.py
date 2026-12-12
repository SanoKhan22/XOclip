"""Local CLI for the hook backfill. The logic lives in `saas/maintenance/hook_backfill.py`.

Run this on a machine that has `XOCLIP_HOSTED_DATABASE_URL` set. The deployed images ship `saas` but not `scripts`, so the
Modal entry point (`modal run -m saas.workers.modal_app::backfill_hook`) is the one to use when the credential is only in
Modal.

    python -m scripts.backfill_hook_document --dry-run
    python -m scripts.backfill_hook_document
"""
import argparse
import os
import sys

sys.path.insert(0, ".")

from saas.maintenance.hook_backfill import backfill


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dry-run", action="store_true", help="report without writing")
    parser.add_argument("--limit", type=int, default=None, help="stop after this many clips")
    args = parser.parse_args(argv)

    url = os.environ.get("XOCLIP_HOSTED_DATABASE_URL")
    if not url:
        print("XOCLIP_HOSTED_DATABASE_URL is not set. Use the Modal entry point instead:\n"
              "  modal run -m saas.workers.modal_app::backfill_hook", file=sys.stderr)
        return 2

    import psycopg
    from psycopg.rows import dict_row

    with psycopg.connect(url, row_factory=dict_row, connect_timeout=10) as conn:
        counts = backfill(conn, dry_run=args.dry_run, limit=args.limit)
        if args.dry_run:
            conn.rollback()
        else:
            conn.commit()
    print(counts)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
