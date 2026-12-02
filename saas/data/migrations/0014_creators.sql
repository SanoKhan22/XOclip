CREATE TABLE xoclip.creators (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid NOT NULL REFERENCES xoclip.workspaces(id) ON DELETE CASCADE,
    name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 100),
    defaults jsonb NOT NULL CHECK (jsonb_typeof(defaults) = 'object'),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX creators_by_workspace ON xoclip.creators (workspace_id, created_at, id);
