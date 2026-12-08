-- Proxy build queue (Goals.md G3.1.2).
--
-- A proxy is derived media, so it needs the same treatment as a remake: a claimable row rather than a fire-and-forget
-- spawn. Without a row there is no record of a failed build, no way to avoid encoding the same clip twice concurrently,
-- and no way to see that a clip has been waiting ten minutes for a proxy that will never arrive.
--
-- The key is content-addressed and unique, which is what makes the whole thing idempotent: two requests for the same
-- window collide on the primary key instead of racing to encode the same bytes.

CREATE TABLE IF NOT EXISTS xoclip.clip_proxies (
    workspace_id  uuid NOT NULL REFERENCES xoclip.workspaces(id) ON DELETE CASCADE,
    attempt_id    uuid NOT NULL,
    clip_id       text NOT NULL,
    -- Content-addressed: workspace/attempt/clip/window-etag. Unique so a duplicate request is a no-op.
    proxy_key     text NOT NULL,
    start_us      bigint NOT NULL CHECK (start_us >= 0),
    end_us        bigint NOT NULL CHECK (end_us > start_us),
    status        text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'ready', 'failed')),
    -- Set once the bytes are in R2. Never cleared: a ready proxy is served until the etag changes.
    size_bytes    bigint,
    attempts      integer NOT NULL DEFAULT 0,
    lease_token   uuid,
    lease_expires_at timestamptz,
    error_code    text,
    created_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (workspace_id, proxy_key)
);

-- One worker per key. A partial unique index is not needed because the primary key already guarantees it.
CREATE INDEX IF NOT EXISTS clip_proxies_claimable
    ON xoclip.clip_proxies (created_at)
    WHERE status IN ('queued', 'running');

CREATE INDEX IF NOT EXISTS clip_proxies_clip
    ON xoclip.clip_proxies (attempt_id, clip_id);

-- A new table inherits NO grants; forgetting this is a runtime permission error, not a build error.
GRANT SELECT, INSERT, UPDATE ON xoclip.clip_proxies TO xoclip_stage_api;
GRANT SELECT, UPDATE ON xoclip.clip_proxies TO xoclip_stage_worker;
