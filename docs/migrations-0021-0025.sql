-- XOclip production migration: 0021 → 0025
-- Run once in Supabase → SQL Editor (postgres role). Additive only: three new columns,
-- two new columns behind them, and three constraint widenings. No data is dropped.
-- Verified 2026-12-07 against a database rebuilt to this project's existing schema,
-- then the five applied on top: all succeeded. Safe to re-run (guards included).

BEGIN;

-- 0021: where a source came from, so an uploaded file and an acquired Twitch VOD share one row shape.
ALTER TABLE xoclip.upload_sessions
    ADD COLUMN IF NOT EXISTS source_kind text NOT NULL DEFAULT 'file';
ALTER TABLE xoclip.upload_sessions
    ADD COLUMN IF NOT EXISTS source_ref text;
ALTER TABLE xoclip.upload_sessions
    ADD COLUMN IF NOT EXISTS acquisition_reason text;

-- One acquisition per provider reference, so a duplicate request cannot start a second download.
CREATE UNIQUE INDEX IF NOT EXISTS upload_sessions_acquiring_source
    ON xoclip.upload_sessions (workspace_id, source_kind, source_ref)
    WHERE source_kind = 'twitch_vod' AND source_ref IS NOT NULL;

-- 0022: the four sub-scores behind a clip's total, with the critique for each.
ALTER TABLE xoclip.clip_artifacts
    ADD COLUMN IF NOT EXISTS dimensions jsonb;

-- 0023: when each stage began, so a client can show where the time went.
ALTER TABLE xoclip.jobs
    ADD COLUMN IF NOT EXISTS stage_times jsonb;

-- 0024: an abandoned upload, as distinct from one that failed verification.
ALTER TABLE xoclip.upload_sessions
    DROP CONSTRAINT IF EXISTS upload_sessions_status_check;
ALTER TABLE xoclip.upload_sessions
    ADD CONSTRAINT upload_sessions_status_check
    CHECK (status IN ('pending', 'ready', 'rejected', 'expired'));

-- 0025: an acquired source has no multipart upload and no known size until the download finishes.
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
        (source_kind = 'twitch_vod' AND size_bytes >= 0)
        OR (size_bytes BETWEEN 1 AND 536870912)
    );

COMMIT;
