-- Activate a model that actually answers.
--
-- Every job created after 2026-12-10 produced clips with `method: loudness` and `windows_failed: 1`. The worker log named
-- the cause, and it was not a missing key:
--
--   ai.selection_block  ...  "model":null, "windows_failed":1, "method":"loudness"
--
-- The AI secret was correct - probed inside the worker image: provider `custom`, model set, 70-character key, base URL set,
-- `ready: True`. What failed was the MODEL. `nvidia/nemotron-3.5-bolt-e4b`, activated 2026-12-03, has since degraded on
-- NVIDIA's side:
--
--   nvidia/nemotron-3.5-bolt-e4b            HTTP 400 "DEGRADED func"
--   nvidia/nemotron-3.5-super-vl-120b-a12b  OK, 2.3 s
--
-- `jobs.recorded_ai_model` is pinned from this table when the job is created, and `runner.py` applies it with
-- `ai.use_selected_model(...)`, which NARROWS the model list to that one id. A pinned model that degrades therefore cannot
-- fall back to the configured model, and every job silently records loudness-only with a "done" status.
--
-- This activates the model that was verified to answer. Previous activations are cleared rather than deleted: the checks
-- table is append-only history, so an operator can still see which model was live when an older clip was scored.
UPDATE xoclip.recorded_ai_model_checks
SET activated_at = NULL
WHERE activated_at IS NOT NULL;

INSERT INTO xoclip.recorded_ai_model_checks (id, tested_by, model, tested_at, activated_at)
VALUES (gen_random_uuid(), '05c93af0-706e-47f6-8029-22f64dca020d',
        'nvidia/nemotron-3.5-super-vl-120b-a12b',
        clock_timestamp(), clock_timestamp());

-- Proven after applying, with one real job through 8769 (8c4b496e):
--   ai.selection_block  "model":"nvidia/nemotron-3.5-super-vl-120b-a12b", "method":"ai",
--                       "windows_succeeded":1, "accepted":5, "fallback_evaluated":0
--   clip_artifacts      clip01..clip05, scores 82/88/85/84/89, every row carrying selection_model
