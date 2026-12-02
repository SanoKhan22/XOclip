ALTER TABLE xoclip.jobs ADD CONSTRAINT jobs_workspace_id_unique UNIQUE (workspace_id, id);

CREATE TABLE xoclip.library_collections (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid NOT NULL,
    user_id uuid NOT NULL,
    name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 60),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (workspace_id, user_id, id),
    FOREIGN KEY (workspace_id, user_id) REFERENCES xoclip.workspace_members ON DELETE CASCADE
);

CREATE UNIQUE INDEX library_collection_names
    ON xoclip.library_collections (workspace_id, user_id, lower(name));

CREATE TABLE xoclip.library_items (
    workspace_id uuid NOT NULL,
    user_id uuid NOT NULL,
    collection_id uuid,
    job_id uuid NOT NULL,
    clip_id text CHECK (clip_id ~ '^[A-Za-z0-9_-]{1,48}$'),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE NULLS NOT DISTINCT (workspace_id, user_id, collection_id, job_id, clip_id),
    FOREIGN KEY (workspace_id, user_id) REFERENCES xoclip.workspace_members ON DELETE CASCADE,
    FOREIGN KEY (workspace_id, user_id, collection_id)
        REFERENCES xoclip.library_collections (workspace_id, user_id, id) ON DELETE CASCADE,
    FOREIGN KEY (workspace_id, job_id) REFERENCES xoclip.jobs (workspace_id, id) ON DELETE CASCADE
);

CREATE INDEX library_items_by_job ON xoclip.library_items (workspace_id, job_id);
