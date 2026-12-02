ALTER TABLE xoclip.job_attempts
    ADD COLUMN dispatch_after timestamptz NOT NULL DEFAULT now();

CREATE INDEX job_attempts_dispatch_due
    ON xoclip.job_attempts (dispatch_after, created_at, id)
    WHERE status = 'queued';
