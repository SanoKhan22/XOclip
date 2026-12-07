-- A source is identified by its recording AND the window it was cut from.
--
-- `upload_sessions_acquiring_source` was unique on (workspace_id, source_kind, source_ref), so only one imported
-- source could ever exist per recording per workspace. That was wrong for a ranged import: the stored object holds
-- only the stretch that was downloaded, so a second window is a different source, not a duplicate. Asking for
-- 0-20 minutes after importing 10-12 minutes is a legitimate request and hit
-- `duplicate key value violates unique constraint` as a 500.
--
-- Two rows are only a duplicate when they name the same recording AND the same window. COALESCE keeps the whole-file
-- case (NULL, NULL) comparable, because NULLs are never equal to each other in a unique index.

DROP INDEX IF EXISTS xoclip.upload_sessions_acquiring_source;

CREATE UNIQUE INDEX upload_sessions_acquiring_source
  ON xoclip.upload_sessions (
    workspace_id, source_kind, source_ref,
    COALESCE(source_start_seconds, -1), COALESCE(source_end_seconds, -1)
  )
  WHERE source_kind IN ('twitch_vod', 'youtube', 'google_drive') AND source_ref IS NOT NULL
    AND status IN ('pending', 'ready');
