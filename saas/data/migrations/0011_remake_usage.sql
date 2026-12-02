-- Keep accepted usage even when a clip or its workspace is deleted.
CREATE TABLE xoclip.remake_usage (
    remake_id uuid PRIMARY KEY,
    account_id uuid NOT NULL,
    seconds integer NOT NULL CHECK (seconds BETWEEN 3 AND 180),
    created_at timestamptz NOT NULL
);

CREATE INDEX remake_usage_by_account ON xoclip.remake_usage (account_id, created_at);
