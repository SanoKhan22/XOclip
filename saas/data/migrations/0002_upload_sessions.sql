CREATE TABLE xoclip.upload_sessions (
    id uuid PRIMARY KEY,
    workspace_id uuid NOT NULL REFERENCES xoclip.workspaces(id) ON DELETE CASCADE,
    created_by uuid NOT NULL,
    filename text NOT NULL,
    size_bytes bigint NOT NULL CHECK (size_bytes BETWEEN 1 AND 536870912),
    object_key text NOT NULL UNIQUE,
    multipart_id text NOT NULL,
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ready', 'rejected')),
    object_etag text,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL DEFAULT now() + interval '1 day',
    CHECK ((status = 'ready') = (object_etag IS NOT NULL))
);
