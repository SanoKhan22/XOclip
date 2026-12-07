-- The window a creator chose, kept so acquisition downloads that window instead of the whole recording.
--
-- `POST /twitch-vod/jobs` accepted `source_range`, used it to compute `source_seconds`, and then dropped the
-- offsets because no column held them. Acquisition downloaded from 0:00 and compared a 120 s expectation against
-- a 15:30 recording's opening two minutes, so every ranged import failed with "The downloaded media does not
-- match the requested duration." Whole-recording imports were unaffected, which is why this went unnoticed.

ALTER TABLE xoclip.upload_sessions
  ADD COLUMN IF NOT EXISTS source_start_seconds integer,
  ADD COLUMN IF NOT EXISTS source_end_seconds integer,
  ADD COLUMN IF NOT EXISTS source_recording_seconds integer;

-- Both offsets are set together or not at all; a half-specified window cannot describe a download.
ALTER TABLE xoclip.upload_sessions
  DROP CONSTRAINT IF EXISTS upload_sessions_source_range_shape;
ALTER TABLE xoclip.upload_sessions
  ADD CONSTRAINT upload_sessions_source_range_shape CHECK (
    (source_start_seconds IS NULL) = (source_end_seconds IS NULL)
    AND (source_start_seconds IS NULL OR source_start_seconds >= 0)
    AND (source_end_seconds IS NULL OR source_end_seconds > source_start_seconds)
  );

COMMENT ON COLUMN xoclip.upload_sessions.source_start_seconds IS
  'Offset into the recording where the requested window begins; NULL means the whole recording.';
COMMENT ON COLUMN xoclip.upload_sessions.source_end_seconds IS
  'Offset where the requested window ends; NULL means the whole recording.';
COMMENT ON COLUMN xoclip.upload_sessions.source_recording_seconds IS
  'Full duration of the remote recording, used to validate a window; NULL for uploaded files.';
