-- Run with a read-only operator connection. Dates are UTC, and the end date is exclusive.
-- psql -v workspace_id=<uuid> -v since=YYYY-MM-DD -v until=YYYY-MM-DD -f scripts/report_clip_choices.sql
WITH observations AS (
    SELECT *
    FROM xoclip.clip_choice_events
    WHERE workspace_id = :'workspace_id'::uuid
      AND observed_day >= :'since'::date
      AND observed_day < :'until'::date
      AND NOT is_remake
      AND recommendation_rank IS NOT NULL
)
SELECT model, prompt_version, recommendation_rank, position, surface, sort, filters,
       count(DISTINCT job_id) AS projects,
       count(DISTINCT (attempt_id, clip_id)) AS clips,
       count(DISTINCT (user_id, attempt_id, clip_id, media_revision))
           FILTER (WHERE kind = 'impression') AS unique_clip_impressions,
       count(DISTINCT (user_id, attempt_id, clip_id, media_revision))
           FILTER (WHERE kind = 'download_requested') AS unique_clip_download_requests
FROM observations
GROUP BY model, prompt_version, recommendation_rank, position, surface, sort, filters
ORDER BY model, prompt_version, recommendation_rank, position, surface, sort, filters;

-- Find projects worth reviewing where a creator requested a download for a lower-ranked clip
-- and never requested the first-ranked clip in the same interval.
SELECT DISTINCT picked.job_id, picked.clip_id, picked.recommendation_rank, picked.model, picked.prompt_version
FROM xoclip.clip_choice_events AS picked
WHERE picked.workspace_id = :'workspace_id'::uuid
  AND picked.observed_day >= :'since'::date AND picked.observed_day < :'until'::date
  AND picked.kind = 'download_requested' AND NOT picked.is_remake AND picked.recommendation_rank > 1
  AND EXISTS (
      SELECT 1 FROM xoclip.clip_choice_events AS top
      WHERE top.user_id = picked.user_id AND top.attempt_id = picked.attempt_id
        AND top.observed_day = picked.observed_day AND top.created_at <= picked.created_at
        AND top.kind = 'impression' AND top.recommendation_rank = 1 AND NOT top.is_remake
  )
  AND NOT EXISTS (
      SELECT 1 FROM xoclip.clip_choice_events AS top
      WHERE top.user_id = picked.user_id AND top.attempt_id = picked.attempt_id
        AND top.observed_day >= :'since'::date AND top.observed_day < :'until'::date
        AND top.kind = 'download_requested' AND top.recommendation_rank = 1 AND NOT top.is_remake
  )
ORDER BY picked.job_id, picked.recommendation_rank, picked.clip_id;
