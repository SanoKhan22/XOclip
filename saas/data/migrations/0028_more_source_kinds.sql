-- YouTube and Google Drive are importable sources, and the size check only excused `twitch_vod`.
--
-- The constraint read `source_kind = 'twitch_vod' AND size_bytes >= 0`, so every other acquired kind had to be
-- at least one byte *at insertion time*. A YouTube or Drive row is created before anything is downloaded, so its
-- only honest size is zero - it would have been rejected by the database, before the worker ever ran.
--
-- The rule the check is actually protecting is "a file upload has a real size; an acquired source does not until
-- it arrives". That is what this states, listing the acquired kinds explicitly so a typo in a kind cannot silently
-- inherit the upload rule.

ALTER TABLE xoclip.upload_sessions
    DROP CONSTRAINT IF EXISTS upload_sessions_size_bytes_check;

ALTER TABLE xoclip.upload_sessions
    ADD CONSTRAINT upload_sessions_size_bytes_check CHECK (
        (source_kind IN ('twitch_vod', 'youtube', 'google_drive') AND size_bytes >= 0)
        OR (size_bytes >= 1 AND size_bytes <= 536870912)
    );

-- The one-of-a-kind index covered only `twitch_vod`, so two concurrent imports of the same YouTube video or the
-- same Drive file were both allowed. `acquiring_active_for` already filters on kind and ref; the index has to
-- protect the same set or the deduplication it relies on is a race.
DROP INDEX IF EXISTS xoclip.upload_sessions_acquiring_source;

CREATE UNIQUE INDEX upload_sessions_acquiring_source
  ON xoclip.upload_sessions (workspace_id, source_kind, source_ref)
  WHERE source_kind IN ('twitch_vod', 'youtube', 'google_drive') AND source_ref IS NOT NULL
    AND status IN ('pending', 'ready');
