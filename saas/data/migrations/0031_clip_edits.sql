-- The edit document (Goals.md G2.3).
--
-- One row per IMMUTABLE revision. A save inserts a new row; nothing is ever updated in place, so history cannot be
-- rewritten and a restore is just another revision whose document happens to equal an older one.
--
-- Only a full snapshot is stored. G2.5 decides on evidence whether diff chains are worth the extra machinery, and the
-- contract is explicit that they are not to be built unless measurement justifies it.

CREATE TABLE IF NOT EXISTS xoclip.clip_edits (
    workspace_id    uuid NOT NULL REFERENCES xoclip.workspaces(id) ON DELETE CASCADE,
    attempt_id      uuid NOT NULL,
    clip_id         text NOT NULL,
    revision        integer NOT NULL CHECK (revision > 0),
    parent_revision integer CHECK (parent_revision IS NULL OR parent_revision >= 0),
    -- The validated document. A CHECK keeps the column an object even if a future writer forgets to validate.
    document        jsonb NOT NULL CHECK (jsonb_typeof(document) = 'object'),
    -- Content hash of the normalised document, so export identity can be compared without diffing JSON, and so an
    -- idempotent replay can prove the body is unchanged rather than hoping key order is stable.
    content_hash    text NOT NULL,
    -- Client-generated. Unique per workspace, which is what makes a timed-out save safe to retry.
    mutation_id     uuid NOT NULL,
    -- Named checkpoint, when the revision was saved with a label. Null for ordinary saves.
    label           text,
    created_by      uuid NOT NULL,
    created_at      timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (workspace_id, attempt_id, clip_id, revision),
    FOREIGN KEY (attempt_id, clip_id) REFERENCES xoclip.clip_artifacts(attempt_id, clip_id) ON DELETE CASCADE
);

-- A retried save must resolve to the same revision, so the mutation id identifies the write, not the attempt.
CREATE UNIQUE INDEX IF NOT EXISTS clip_edits_mutation
    ON xoclip.clip_edits (workspace_id, mutation_id);

-- Loading the head is the hot path: the newest revision for one clip.
CREATE INDEX IF NOT EXISTS clip_edits_head
    ON xoclip.clip_edits (workspace_id, attempt_id, clip_id, revision DESC);

-- Asking for revisions by their named checkpoint.
CREATE INDEX IF NOT EXISTS clip_edits_labels
    ON xoclip.clip_edits (workspace_id, attempt_id, clip_id, label) WHERE label IS NOT NULL;

-- A NEW TABLE INHERITS NONE OF THE SCHEMA'S GRANTS. This exact omission made the first live share call fail with
-- `permission denied for table clip_shares` after every unit test passed, so it is granted here rather than later.
-- No DELETE: history is append-only, and a revision that can be deleted is not history.
GRANT SELECT, INSERT ON xoclip.clip_edits TO xoclip_stage_api;
GRANT SELECT ON xoclip.clip_edits TO xoclip_stage_worker;
