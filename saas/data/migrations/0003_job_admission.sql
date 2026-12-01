ALTER TABLE xoclip.upload_sessions
    ADD CONSTRAINT upload_sessions_workspace_id_unique UNIQUE (workspace_id, id);

CREATE TABLE xoclip.jobs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid NOT NULL,
    source_id uuid NOT NULL,
    created_by uuid NOT NULL,
    idempotency_key uuid NOT NULL,
    status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed', 'cancelled')),
    stage text NOT NULL DEFAULT 'Queued',
    created_at timestamptz NOT NULL DEFAULT now(),
    cancel_requested_at timestamptz,
    UNIQUE (workspace_id, idempotency_key),
    FOREIGN KEY (workspace_id, source_id) REFERENCES xoclip.upload_sessions(workspace_id, id)
);

CREATE INDEX jobs_active_by_workspace ON xoclip.jobs (workspace_id) WHERE status IN ('queued', 'running');
CREATE INDEX jobs_by_source ON xoclip.jobs (workspace_id, source_id);

CREATE TABLE xoclip.job_attempts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    job_id uuid NOT NULL REFERENCES xoclip.jobs(id) ON DELETE CASCADE,
    attempt_no integer NOT NULL CHECK (attempt_no > 0),
    status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed', 'cancelled')),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (job_id, attempt_no)
);

CREATE INDEX job_attempts_queued ON xoclip.job_attempts (created_at, id) WHERE status = 'queued';
