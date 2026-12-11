-- When the rubric judged this clip (Goals.md G4.1).
--
-- `selection_model` and `selection_prompt` already record WHICH model and WHICH rubric version produced a clip's score, so
-- a ranking can be explained. What was missing is WHEN: without a timestamp the two cannot be tied to a rubric revision that
-- was live on a particular day, and a score cannot be compared against a later one with any confidence about what changed.
--
-- Nullable on purpose. Every clip scored before this column existed genuinely has no recorded judgement time, and inventing
-- one from `created_at` would claim a precision the row never had. "Never recorded" is the honest answer for those rows, and
-- differs from "recorded as now".
--
-- No default: the worker stamps it from the run that did the judging, not from whenever the migration ran.

ALTER TABLE xoclip.clip_artifacts
    ADD COLUMN scored_at timestamptz;

COMMENT ON COLUMN xoclip.clip_artifacts.scored_at IS
    'When the rubric produced this score. NULL for clips judged before this column existed.';
