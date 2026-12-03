ALTER TABLE xoclip.clip_artifacts
    ADD COLUMN selection_model text,
    ADD COLUMN selection_prompt text,
    ADD COLUMN recommendation_rank integer CHECK (recommendation_rank > 0),
    ADD CHECK (recommendation_rank IS NULL OR
        (selection_model IS NOT NULL AND selection_prompt IS NOT NULL AND score IS NOT NULL));

CREATE TABLE xoclip.clip_choice_events (
    workspace_id uuid NOT NULL REFERENCES xoclip.workspaces(id) ON DELETE CASCADE,
    job_id uuid NOT NULL REFERENCES xoclip.jobs(id) ON DELETE CASCADE,
    attempt_id uuid NOT NULL,
    clip_id text NOT NULL,
    user_id uuid NOT NULL,
    media_revision text NOT NULL CHECK (media_revision ~ '^[0-9a-f]{32}$'),
    kind text NOT NULL CHECK (kind IN ('impression', 'download_requested')),
    surface text NOT NULL CHECK (surface IN ('grid', 'list', 'dialog')),
    position integer CHECK (position BETWEEN 1 AND 20),
    sort text NOT NULL CHECK (sort IN ('score', 'new', 'longest', 'title')),
    filters jsonb NOT NULL,
    score integer,
    model text,
    prompt_version text,
    recommendation_rank integer CHECK (recommendation_rank > 0),
    is_remake boolean NOT NULL,
    observed_day date NOT NULL DEFAULT ((now() AT TIME ZONE 'UTC')::date),
    created_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (attempt_id, clip_id) REFERENCES xoclip.clip_artifacts(attempt_id, clip_id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX one_clip_impression_per_context
    ON xoclip.clip_choice_events (user_id, attempt_id, clip_id, media_revision, observed_day,
        surface, COALESCE(position, 0), sort, filters)
    WHERE kind = 'impression';
CREATE UNIQUE INDEX one_clip_download_per_day
    ON xoclip.clip_choice_events (user_id, attempt_id, clip_id, media_revision, observed_day)
    WHERE kind = 'download_requested';
CREATE INDEX clip_choices_by_workspace_day
    ON xoclip.clip_choice_events (workspace_id, observed_day);
CREATE INDEX clip_choices_by_artifact
    ON xoclip.clip_choice_events (attempt_id, clip_id);

ALTER TABLE xoclip.clip_choice_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON xoclip.clip_choice_events FROM PUBLIC;
