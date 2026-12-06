-- Where a source came from, so an uploaded file and an acquired Twitch VOD share one row shape.
--
-- Existing uploads are files the creator sent, so they are backfilled as 'file' and need no source_ref.
-- An acquiring VOD row carries the provider reference, which is what the acquisition worker downloads and
-- what a duplicate request is deduplicated against.
ALTER TABLE xoclip.upload_sessions
    ADD COLUMN source_kind text NOT NULL DEFAULT 'file'
        CHECK (source_kind IN ('file', 'twitch_vod')),
    ADD COLUMN source_ref text,
    ADD COLUMN acquisition_reason text;

-- A file has no provider reference; an acquired source must have one, or the worker cannot know what to fetch.
ALTER TABLE xoclip.upload_sessions
    ADD CONSTRAINT upload_sessions_source_ref_shape CHECK (
        (source_kind = 'file' AND source_ref IS NULL)
        OR (source_kind = 'twitch_vod' AND source_ref IS NOT NULL)
    );

-- One acquiring source per (workspace, provider reference), so a double click on the same recording downloads
-- once. Partial, so any number of ordinary file uploads and finished sources coexist.
CREATE UNIQUE INDEX upload_sessions_acquiring_source
    ON xoclip.upload_sessions (workspace_id, source_ref)
    WHERE source_ref IS NOT NULL AND status IN ('pending', 'ready');
