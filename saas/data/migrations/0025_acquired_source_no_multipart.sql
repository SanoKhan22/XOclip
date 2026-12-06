-- An acquired source has no multipart upload and no known size until the download finishes.
--
-- A file arrives in parts, so `multipart_id` and `size_bytes` are meaningful up front. A Twitch VOD is
-- downloaded by a worker and written with a single put, so there is no upload id and no size to record while it
-- is pending, and the NOT NULL and range constraints made every acquisition fail (Goals.md G1.3,
-- TWITCH-VOD-PLAN.md step 2). Files keep the stricter rules.
ALTER TABLE xoclip.upload_sessions
    ALTER COLUMN multipart_id DROP NOT NULL;

ALTER TABLE xoclip.upload_sessions
    DROP CONSTRAINT IF EXISTS upload_sessions_multipart_shape;
ALTER TABLE xoclip.upload_sessions
    ADD CONSTRAINT upload_sessions_multipart_shape CHECK (
        status <> 'pending' OR source_kind <> 'file' OR multipart_id IS NOT NULL
    );

ALTER TABLE xoclip.upload_sessions
    DROP CONSTRAINT IF EXISTS upload_sessions_size_bytes_check;
ALTER TABLE xoclip.upload_sessions
    ADD CONSTRAINT upload_sessions_size_bytes_check CHECK (
        -- A twitch source may be zero-sized because its size is unknown until the download runs, and a failed
        -- acquisition never learns one. Keyed on the kind, not the status, so a rejection is storable too.
        (source_kind = 'twitch_vod' AND size_bytes >= 0)
        OR (size_bytes BETWEEN 1 AND 536870912)
    );
