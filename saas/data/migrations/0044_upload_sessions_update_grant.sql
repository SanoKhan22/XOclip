-- The API could not finalize an upload: `permission denied for table upload_sessions`.
--
-- Found by the DG7.1 live pipeline regression, which is exactly what that test is for. Uploading a real video got as far as a
-- 201 session and a 200 part, then `POST /uploads/{id}/finalize` answered 500. The Modal API log gave the real error:
--
--   psycopg.errors.InsufficientPrivilege: permission denied for table upload_sessions
--     File "/root/saas/api/uploads.py", line 245, in finalize
--
-- `finalize` does not merely read the session: it measures the object and then calls `uploads.finish(...)`, which UPDATEs the
-- row to `ready` with the verified etag and duration. `xoclip_stage_api` had SELECT and INSERT on this table and never UPDATE,
-- so every part upload succeeded and the last step always failed. The browser could only report a generic 500 because no
-- exception handler maps InsufficientPrivilege to a sentence.
--
-- Why every earlier test passed: the unit tests build the schema and connect as the OWNER, and the local run uses SQLite, which
-- has no table-level grants at all. Only a real Postgres connection as the API's own role shows this. It is the same omission
-- 0031_clip_edits.sql records for `clip_shares`: a new table inherits none of the schema's grants.
--
-- Deliberately NOT granted:
--   DELETE   - an upload session records bytes that exist in R2. Deleting the row while the object remains orphans the object,
--              and the abandonment path marks `abandoned` rather than deleting (0024).
--   TRUNCATE, TRIGGER, REFERENCES - none is needed by the API, and each widens the blast radius of a compromised key.
--
-- `xoclip.jobs` was considered and deliberately left alone. The UPDATEs in `saas/data/attempts.py` belong to the worker path;
-- no API module imports it, so granting the API UPDATE on `jobs` would be a speculative widening of its rights. If an API path
-- ever needs it, that change adds its own migration with the reason.
--
-- Idempotent: GRANT repeats harmlessly, so re-running this migration is safe.

GRANT UPDATE ON xoclip.upload_sessions TO xoclip_stage_api;

-- The worker reads the session to find the object it must transcode but never writes it: the API owns the upload lifecycle.
-- SELECT only, stated explicitly so the asymmetry is deliberate rather than an oversight.
GRANT SELECT ON xoclip.upload_sessions TO xoclip_stage_worker;

-- Proven after applying, against the live database:
--   select has_table_privilege('xoclip_stage_api', 'xoclip.upload_sessions', 'UPDATE');   -- t, then re-run the pipeline
