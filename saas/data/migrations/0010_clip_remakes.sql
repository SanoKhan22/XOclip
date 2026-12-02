CREATE TABLE xoclip.clip_remakes (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid NOT NULL REFERENCES xoclip.workspaces(id) ON DELETE CASCADE,
    attempt_id uuid NOT NULL,
    clip_id text NOT NULL,
    created_by uuid NOT NULL,
    idempotency_key uuid NOT NULL,
    edit jsonb NOT NULL CHECK (jsonb_typeof(edit) = 'object'),
    status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed')),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (workspace_id, created_by, idempotency_key),
    FOREIGN KEY (attempt_id, clip_id) REFERENCES xoclip.clip_artifacts(attempt_id, clip_id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX one_active_remake_per_clip
    ON xoclip.clip_remakes (attempt_id, clip_id) WHERE status IN ('queued', 'running');
CREATE INDEX clip_remakes_by_workspace ON xoclip.clip_remakes (workspace_id, created_at);
CREATE INDEX clip_remakes_by_artifact ON xoclip.clip_remakes (attempt_id, clip_id);
