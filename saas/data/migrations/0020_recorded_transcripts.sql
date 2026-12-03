CREATE TABLE xoclip.recorded_transcripts (
    attempt_id uuid PRIMARY KEY REFERENCES xoclip.job_attempts(id) ON DELETE CASCADE,
    object_key text NOT NULL UNIQUE,
    object_etag text NOT NULL,
    size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 16777216),
    word_count integer NOT NULL CHECK (word_count >= 0),
    model text,
    language text,
    coverage_start double precision,
    coverage_end double precision,
    CHECK (
        (word_count = 0 AND coverage_start IS NULL AND coverage_end IS NULL) OR
        (word_count > 0 AND coverage_start IS NOT NULL AND coverage_end IS NOT NULL
         AND coverage_start >= 0 AND coverage_end >= coverage_start
         AND coverage_end < 'Infinity'::double precision)
    )
);

ALTER TABLE xoclip.recorded_transcripts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON xoclip.recorded_transcripts FROM PUBLIC;
