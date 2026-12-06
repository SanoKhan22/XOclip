-- The four sub-scores behind a clip's 0-100 total, with the critique for each.
--
-- shape: {"hook": {"score": 8, "comment": "…"}, "coherence": {…}, "connection": {…}, "trend": {…}}
-- null when the model answered with only a total, and on clips scored before this column existed.
ALTER TABLE xoclip.clip_artifacts
    ADD COLUMN dimensions jsonb;
