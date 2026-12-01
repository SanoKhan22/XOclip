CREATE TABLE xoclip.hosted_admission (
    id boolean PRIMARY KEY DEFAULT true CHECK (id),
    paused boolean NOT NULL DEFAULT false,
    updated_at timestamptz NOT NULL DEFAULT now(),
    updated_by uuid
);

INSERT INTO xoclip.hosted_admission DEFAULT VALUES;
