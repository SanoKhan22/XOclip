ALTER TABLE xoclip.jobs ADD COLUMN progress double precision NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 1);

ALTER TABLE xoclip.job_attempts
    ADD COLUMN lease_token uuid,
    ADD COLUMN lease_expires_at timestamptz,
    ADD COLUMN checkpoint jsonb NOT NULL DEFAULT '{}'::jsonb,
    ADD CHECK ((lease_token IS NULL) = (lease_expires_at IS NULL)),
    ADD CHECK (status = 'running' OR lease_token IS NULL);

CREATE UNIQUE INDEX job_attempts_one_active ON xoclip.job_attempts (job_id) WHERE status IN ('queued', 'running');
CREATE INDEX job_attempts_expiry ON xoclip.job_attempts (lease_expires_at, id) WHERE status = 'running';
