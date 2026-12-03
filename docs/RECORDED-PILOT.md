# Recorded clipping pilot

## Weekly measurement

Use jobs admitted in the previous seven days for the operational pulse. Keep the date, deployment revision, and sample size. Count deleted jobs because they still used capacity. This aggregate includes operator and synthetic jobs. Keep a separate consented cohort for creator outcomes.

```sql
WITH sample_window AS (
  SELECT now() AS until
), cohort AS (
  SELECT j.id, j.status, j.source_seconds, j.creator_id
  FROM xoclip.jobs j CROSS JOIN sample_window w
  WHERE j.created_at >= w.until - interval '7 days' AND j.created_at < w.until
)
SELECT count(*) AS submitted,
       count(*) FILTER (WHERE status = 'done') AS completed,
       count(*) FILTER (WHERE status = 'failed') AS failed,
       count(*) FILTER (WHERE status = 'cancelled') AS cancelled,
       count(*) FILTER (WHERE status IN ('queued', 'running')) AS active,
       count(*) FILTER (WHERE creator_id IS NOT NULL) AS creator_attributed,
       coalesce(sum(source_seconds), 0) AS measured_source_seconds,
       count(*) FILTER (WHERE source_seconds IS NULL) AS missing_source_duration
FROM cohort;
```

On 2026-12-02, the live Supabase query returned 22 submissions, 13 completed, one failed, eight cancelled, and zero active. One job had creator attribution. Five jobs had measured durations totaling 1,680 source seconds. The other 17 had no stored source duration. These counts describe the shared pilot environment.

| Measure | How to record it |
| --- | --- |
| First playable clip | Record elapsed wall time from Make clips to the first decoded playback frame. Separately calculate admission to publication from correlated API and Modal logs. Include source length, cold or warm run, and attempt count. |
| Completion and retries | Count done, failed, cancelled and active separately. Use the job ID and attempt ID to check repeated attempts and first failing stage. |
| Useful clips and missed moments | Ask the creator which clips they would keep or publish and which moment was missed. Record ranges or notes with consent. Count each kept clip once. |
| Downloads | Count a confirmed browser download in an observed session. API link issuance can also happen for playback. |
| Cost per usable export | Divide attributable metered compute, model and storage cost in USD by the count of distinct clips creators said they would use. Include retry spend. Report missing cost components and leave the ratio blank when the denominator is zero. |

Use the same short-source upload path on 8769 for the first sessions. Record run evidence without email addresses, signed URLs or private media. Report sample size with timing and cost. Verify the workspace spending cap before expanding invitations.

## First hosted recorded-link slice

Start with Twitch VOD discovery for a linked creator. Twitch Get Videos supports video and broadcaster IDs, token-authenticated metadata and duration. Confirm how the pilot can obtain full VOD media for processing before enabling import. Twitch documents a separate download endpoint for clips. YouTube metadata discovery can be handled independently of media acquisition. [Twitch Videos](https://dev.twitch.tv/docs/api/reference/videos) · [Twitch Clips](https://dev.twitch.tv/docs/api/reference/clips) · [YouTube API developer policies](https://developers.google.com/youtube/terms/developer-policies/)

- [x] Add owner-managed creator channel linkage in FastAPI and return the provider’s stable broadcaster ID. Keep channel lookup in Setup and show unavailable and disconnected states.
- [x] Add a bearer-authenticated recorded-link preview in the existing composer. Parse the provider and video ID, then query the provider by ID. Test unsupported URLs, missing videos, wrong broadcasters, and provider errors.
- [ ] Configure the Twitch app credentials as server-only `XOCLIP_TWITCH_CLIENT_ID` and `XOCLIP_TWITCH_CLIENT_SECRET` on the existing Modal API secret. Apply migration `0017_creator_twitch_channel.sql` and grant `UPDATE (twitch_channel)` to the deployed API database role. Verify the API role can read and write the column, then deploy the API, proxy and dashboard and test a real public VOD in an invited workspace. Use provider [app registration](https://dev.twitch.tv/docs/authentication/register-app/) and [client credentials](https://dev.twitch.tv/docs/authentication/getting-tokens-oauth/#client-credentials-grant-flow) for setup.
- [ ] With an authorized media path, persist an import associated with the workspace, creator, provider video ID and retry key. Stage media privately in R2, verify bytes and duration, and submit the ready source through existing FastAPI job admission. The current Modal render worker can then use the same path as an upload.
- [ ] Use a consenting test creator to verify reserved seconds, repeated submission, storage failure, workspace isolation, published clips, and playback. Continue offering the existing MP4 upload while the provider path is being verified.
