-- When each stage of a job began, so a client can show where the time went and not only where it is now.
--
-- Shape: {"acquisition": 1767225600.1, "curation": 1767225712.4, ...} -- epoch seconds, first sighting wins.
-- Null on jobs that ran before this column existed; a reader must treat absent as unknown, not as zero.
ALTER TABLE xoclip.jobs
    ADD COLUMN stage_times jsonb;
