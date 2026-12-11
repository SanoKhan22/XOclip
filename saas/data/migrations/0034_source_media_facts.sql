-- What a source actually is, not just how long it is (Goals.md G3.1.1).
--
-- `probe_media`/`parse_probe`/`MediaProbe` already model rotation, frame rate and variable frame rate correctly, and
-- `MediaProbe`'s own docstring explains why they matter: "a phone video stored as 1080x1920 with a 90-degree display matrix
-- shows as 1920x1080, and every crop, aspect and canvas calculation downstream must use those or it will cut from the wrong
-- axis." Nothing called them and no column held the result, so the facts were computed and discarded.
--
-- This is the column. It is null for sources ingested before it existed, and for Twitch/Drive imports whose probe is a
-- separate path; a null means "not measured", which is different from "measured and unremarkable".

ALTER TABLE xoclip.upload_sessions
    ADD COLUMN media_facts jsonb;

COMMENT ON COLUMN xoclip.upload_sessions.media_facts IS
    'Oriented width/height, rotation, frame rate and a VFR flag, from probe_media at ingest. NULL = never measured.';
