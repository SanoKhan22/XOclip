CREATE SCHEMA xoclip;
REVOKE ALL ON SCHEMA xoclip FROM PUBLIC;

CREATE TABLE xoclip.workspaces (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    personal_owner_id uuid NOT NULL UNIQUE,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE xoclip.workspace_members (
    workspace_id uuid NOT NULL REFERENCES xoclip.workspaces(id) ON DELETE CASCADE,
    user_id uuid NOT NULL,
    role text NOT NULL CHECK (role IN ('owner', 'member')),
    PRIMARY KEY (workspace_id, user_id)
);

CREATE INDEX workspace_members_by_user ON xoclip.workspace_members (user_id, workspace_id);
