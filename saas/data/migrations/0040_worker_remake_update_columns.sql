-- Let the worker write the failure reason it now records.
--
-- `clip_remakes` is NOT updated by a table-wide GRANT: the worker role holds COLUMN-level UPDATE on exactly four
-- columns (status, lease_token, lease_expires_at, render_attempts). That is deliberate - the worker marks its own lease
-- and status and nothing else, so a bug in a worker cannot rewrite a creator's edit payload or revision pin.
--
-- 0039 added `failure_reason` and the runner began writing it, which failed with `InsufficientPrivilege`. The render
-- survived it as `worker_lost` rather than an error, because `finish` is what raises - so the export looked like it had
-- lost its lease and no reason was recorded. Caught by exporting a clip after deploying 0039.
--
-- The four existing column grants are NOT reproduced anywhere in this directory; they were applied out of band. They are
-- restated here so a fresh database built from migrations can actually run the worker, which it previously could not.

GRANT UPDATE (status, lease_token, lease_expires_at, render_attempts, failure_reason)
    ON xoclip.clip_remakes TO xoclip_stage_worker;
