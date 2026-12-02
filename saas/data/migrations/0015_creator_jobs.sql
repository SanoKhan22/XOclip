ALTER TABLE xoclip.creators ADD UNIQUE (workspace_id, id);
ALTER TABLE xoclip.jobs
    ADD COLUMN creator_id uuid,
    ADD COLUMN clip_options jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(clip_options) = 'object'),
    ADD COLUMN clip_overrides jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(clip_overrides) = 'object'),
    ADD FOREIGN KEY (workspace_id, creator_id) REFERENCES xoclip.creators(workspace_id, id);

CREATE INDEX jobs_by_creator ON xoclip.jobs (workspace_id, creator_id, created_at, id)
    WHERE creator_id IS NOT NULL AND deleted_at IS NULL;
