-- The unique index forbade a retry that the code intends to allow.
--
-- `uploads.acquiring_active_for` excludes `rejected` "so the creator can retry a failed acquisition", but the
-- index covered every twitch_vod row regardless of status. Pressing Fetch again after a failure raised
-- UniqueViolation, which surfaced as a 500 - so the retry the UI offers ("Try fetching again") could never work.
-- Only live rows must be unique: a pending fetch and a ready source are one-of-a-kind, a rejected one is history.

DROP INDEX IF EXISTS xoclip.upload_sessions_acquiring_source;

CREATE UNIQUE INDEX upload_sessions_acquiring_source
  ON xoclip.upload_sessions (workspace_id, source_kind, source_ref)
  WHERE source_kind = 'twitch_vod' AND source_ref IS NOT NULL
    AND status IN ('pending', 'ready');
