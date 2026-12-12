-- Revokes the temporary INSERT granted in 0041.
--
-- `clip_edits` is API-owned in steady state: the worker writes artifacts, remakes and proxies, and nothing in the request
-- path needs to append an edit revision. The grant existed only so the one-shot hook backfill could run from the image
-- that holds the database credential.
--
-- Both statements are safe to re-run. `REVOKE` on a privilege that is already absent is a no-op, and `GRANT` in 0041 is
-- idempotent, so a database built from these files in order ends up in exactly the state the live database was left in:
-- API role INSERT on `clip_edits`, worker role SELECT only.

REVOKE INSERT ON xoclip.clip_edits FROM xoclip_stage_worker;
