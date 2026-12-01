ALTER TABLE xoclip.upload_sessions
    ADD COLUMN source_seconds integer CHECK (source_seconds > 0);

ALTER TABLE xoclip.jobs
    ADD COLUMN source_seconds integer CHECK (source_seconds > 0);

CREATE INDEX jobs_source_usage_by_account ON xoclip.jobs (created_by, created_at)
    WHERE source_seconds IS NOT NULL;
