CREATE TABLE xoclip.recorded_ai_model_checks (
    id uuid PRIMARY KEY,
    tested_by uuid NOT NULL,
    model text NOT NULL CHECK (char_length(model) BETWEEN 1 AND 120),
    tested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    activated_at timestamptz
);

CREATE INDEX recorded_ai_model_checks_active
    ON xoclip.recorded_ai_model_checks (activated_at DESC, id DESC)
    WHERE activated_at IS NOT NULL;

ALTER TABLE xoclip.jobs ADD COLUMN recorded_ai_model text;
