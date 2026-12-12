-- TEMPORARY privilege, needed because the maintenance images ship `saas` and not `scripts`.
--
-- The hook backfill (0043's neighbour in spirit, `saas/maintenance/hook_backfill.py`) APPENDS one revision per clip whose
-- stored document predates `document.hook`. It runs from the worker image, because that is where the database credential
-- lives - but `clip_edits` is API-owned: the worker holds SELECT only, correctly, since nothing in the request path needs
-- to append a revision.
--
-- So INSERT is granted for the length of one run and revoked immediately in 0042. Leaving it granted would widen what a
-- worker bug could reach, permanently, to support a repair that happens once.
--
-- This pair is recorded as real migration files even though the grant is not part of the steady state: the CI check
-- fails on a gap in the sequence, and a gap means either a migration was deleted after being applied or one never reached
-- the repository. Both possibilities are worse than a temporary grant written down.

GRANT INSERT ON xoclip.clip_edits TO xoclip_stage_worker;
