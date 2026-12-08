-- Share tokens for clips (Goals.md G2.1).
--
-- Only the SHA-256 of a token is stored. Storing the token itself would make every leaked row a working link to
-- somebody's video; with a hash, a leak exposes no usable token at all. The plaintext is returned once, at creation.
--
-- `expires_at` bounds every share automatically so a forgotten link stops working; `revoked_at` kills one deliberately
-- and is checked before expiry, so revoking is never advisory.

CREATE TABLE IF NOT EXISTS xoclip.clip_shares (
    token_hash   text PRIMARY KEY,
    workspace_id uuid NOT NULL REFERENCES xoclip.workspaces(id) ON DELETE CASCADE,
    job_id       uuid NOT NULL REFERENCES xoclip.jobs(id) ON DELETE CASCADE,
    clip_id      text NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
    expires_at   timestamptz NOT NULL,
    revoked_at   timestamptz
);

-- Redeeming looks up by hash; listing a clip's shares looks up by clip.
CREATE INDEX IF NOT EXISTS clip_shares_clip ON xoclip.clip_shares (workspace_id, job_id, clip_id);

-- A new table does NOT inherit the schema's grants, which is why the first live call answered
-- `InsufficientPrivilege: permission denied for table clip_shares` while every query syntactically succeeded. The API
-- role needs SELECT/INSERT/UPDATE (issue, redeem, revoke) and never DELETE: a share is revoked, not removed, so the
-- audit of what was shared stays intact.
GRANT SELECT, INSERT, UPDATE ON xoclip.clip_shares TO xoclip_stage_api;
GRANT SELECT ON xoclip.clip_shares TO xoclip_stage_worker;
