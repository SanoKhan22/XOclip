CREATE TABLE xoclip.clip_artifacts (
    attempt_id uuid NOT NULL REFERENCES xoclip.job_attempts(id) ON DELETE CASCADE,
    clip_id text NOT NULL CHECK (clip_id ~ '^[A-Za-z0-9_-]{1,48}$'),
    object_key text NOT NULL UNIQUE,
    object_etag text NOT NULL,
    size_bytes bigint NOT NULL CHECK (size_bytes > 0),
    title text NOT NULL,
    start_seconds double precision NOT NULL CHECK (start_seconds >= 0),
    end_seconds double precision NOT NULL CHECK (end_seconds > start_seconds AND end_seconds < 'Infinity'::double precision),
    PRIMARY KEY (attempt_id, clip_id)
);

CREATE UNIQUE INDEX job_attempts_one_done ON xoclip.job_attempts (job_id) WHERE status = 'done';
