-- Outcome events and the consent that governs them (Goals.md G4.5).
--
-- Two additions, and one deliberate non-addition.
--
-- **1. More kinds of event.** `0019` recorded `impression` and `download_requested`: what a creator was shown and what they
-- asked to download. Those say nothing about whether the clip was ever OPENED, EXPORTED or PUBLISHED, which are the outcomes
-- a ranking can actually be judged against - a download that nobody opened is not evidence the recommendation was good.
--
-- **2. Consent.** Aggregate feedback is only legitimate for a creator who agreed to it. A workspace may opt out, and the
-- opt-out has to be recorded where the events are written, not only in a privacy policy. `feedback_consent` is nullable
-- because "never asked" is a real and different state from "asked and declined": the first should prompt, the second must not.
--
-- **3. Not added: a per-user identity on the aggregate.** The aggregates below group by workspace and day and carry no user
-- column, so a report cannot reconstruct one person's viewing. That is the point of an aggregate, and adding a user column
-- "for debugging" would quietly undo it.

ALTER TABLE xoclip.clip_choice_events
    DROP CONSTRAINT clip_choice_events_kind_check;

ALTER TABLE xoclip.clip_choice_events
    ADD CONSTRAINT clip_choice_events_kind_check
    CHECK (kind IN ('impression', 'opened', 'download_requested', 'exported', 'published'));

-- The outcome kinds fire many times per clip per day, and unlike an impression there is no "one per context" meaning: a
-- creator can open a clip twice and both happened. Replay protection for them is the caller's `event_id`, below, rather than
-- a unique index on the attributes - two genuinely distinct openings look identical by attribute.
ALTER TABLE xoclip.clip_choice_events
    ADD COLUMN event_id uuid;

-- A replay of the same event carries the same id, so a retry after a timeout cannot double-count. The partial index covers
-- only rows that have an id, which is every non-impression event written from here on.
CREATE UNIQUE INDEX one_clip_event_per_id
    ON xoclip.clip_choice_events (event_id)
    WHERE event_id IS NOT NULL;

COMMENT ON COLUMN xoclip.clip_choice_events.event_id IS
    'Caller-generated id for replay protection. NULL on legacy and impression rows.';

ALTER TABLE xoclip.workspaces
    ADD COLUMN feedback_consent boolean,
    ADD COLUMN feedback_consent_at timestamptz;

COMMENT ON COLUMN xoclip.workspaces.feedback_consent IS
    'NULL = never asked, TRUE = agreed to aggregate feedback, FALSE = declined. NULL and FALSE are different states.';

-- An export outcome records the score version it was produced under, so a change in ranking quality can be attributed to a
-- rubric change rather than to the clips happening to be better that week. `exported` and `published` rows carry these.
ALTER TABLE xoclip.clip_choice_events
    ADD COLUMN score_version text,
    ADD COLUMN source_start double precision,
    ADD COLUMN source_end double precision;

COMMENT ON COLUMN xoclip.clip_choice_events.score_version IS
    'The rubric version the clip was scored under, copied at event time so a later re-score cannot rewrite history.';

-- The reconcile query: rough counts per workspace per day, which must add up to the events that exist.
CREATE INDEX clip_choices_by_day_kind
    ON xoclip.clip_choice_events (workspace_id, observed_day, kind);
