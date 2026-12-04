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

Start with Twitch VOD discovery for a linked creator. Twitch Get Videos supports video and broadcaster IDs, token-authenticated metadata and duration. Reuse Studio’s public media helpers for bounded ingestion and benchmark them before enabling import. Helix provides discovery while direct public links can use the media path during a metadata outage. Twitch documents a separate download endpoint for clips. YouTube metadata discovery can be handled independently of media acquisition. [Twitch Videos](https://dev.twitch.tv/docs/api/reference/videos) · [Twitch Clips](https://dev.twitch.tv/docs/api/reference/clips) · [YouTube API developer policies](https://developers.google.com/youtube/terms/developer-policies/)

- [x] Add owner-managed creator channel linkage in FastAPI and return the provider’s stable broadcaster ID. Keep channel lookup in Setup and show unavailable and disconnected states.
- [x] Add a bearer-authenticated recorded-link preview in the existing composer. Parse the provider and video ID, then query the provider by ID. Test unsupported URLs, missing videos, wrong broadcasters, and provider errors.
- [x] Store the server-only Twitch credentials in the dedicated Modal secret `xoclip-twitch-api`. Apply migration 0017 and verify API role read and update access. Verified direct Twitch token, channel and VOD metadata requests.
- [x] Verify signed-in Twitch channel linkage on 8769. The owner confirmed Creator Setup connected `alois_nl`.
- [ ] Verify a signed-in preview in an invited workspace after deploying the API with its dedicated Twitch secret.
- [x] Measure local audio-only and range requests with the existing Studio helpers. Run `python -m scripts.check_audio_first_hls` in the hosted worker test image with networking disabled. One 60-second synthetic source with two-second HLS segments transferred 4,370,431 bytes and 30 video segments as a full download. Audio-only fetched 593,102 bytes and zero video segments. The exact 40–46 second range fetched 858,215 bytes and six video segments and produced a six-second MP4. Combined transfer was 1,451,317 bytes, about 67% lower in this fixture. The range was chosen in advance. Twitch playback playlists, automatic moment selection and timestamp alignment on real media remain unverified.
- [x] Verify channel browsing feasibility with Twitch Get Videos. The linked `alois_nl` broadcaster returned three archive VODs and a next-page cursor. Helix identified the supplied VOD `2947656861` as a different broadcaster's recording. Its local audio fetch exceeded the 90-second test limit before the selected-range and full-download comparison.
- [x] Add an on-demand **Twitch recordings** picker in Creator Clips. FastAPI checks workspace membership and requests up to 10 archive results per page for the linked broadcaster. Desktop and mobile fixtures verified title, date, pagination, selection through the existing preview, and zero clip submissions.
- [ ] Release the FastAPI route and matching Next.js export. On 8769, sign in, open a linked creator’s Clips tab, browse recordings, choose one, and confirm the preview shows the same title and duration. Check that the job list and usage are unaffected.
- [x] Retrieve a short range from the user-supplied public `alois_nl` VOD `2946028793` in the local worker image. The requested 40–46 second range at 480p completed in about five seconds and produced a 368.70 KiB MP4. FFprobe confirmed audio, video, and six seconds of duration. FFmpeg decoded it without errors. This verifies manual range retrieval on one VOD. Network byte savings, absolute start alignment and automatic selection remain open.
- [x] Measure local network bytes and near-end seeking on the 930-second VOD `2946028793`. Separate Docker network counters include metadata and protocol overhead. At 00:40–00:46, 5,403,983 bytes received produced a 377,547-byte MP4 (14.31×) in 5.62 seconds. At 15:00–15:06, 5,987,274 bytes produced a 408,276-byte MP4 (14.66×) in 7.07 seconds. Both clips probed at six seconds. A separate FFmpeg debug run opened five segment URLs for the early range. These results rule out the proposed 2× transfer target for this path.
- [x] Verify Twitch's separate Audio_Only rendition for this VOD. Explicit audio-only selection received 24,922,091 bytes and produced a 17,248,579-byte audio file in 104.14 seconds. Keep audio-only selection explicit because stripping video with FFmpeg can still fetch video from a combined rendition.
- [x] Verify selected-range alignment locally. A synthetic 60-second HLS source returned six-second MP4s for 00:40–00:46 and 00:53–00:59. An interior frame at source offset +0.5 seconds scored 0.997 and 0.995 SSIM against the full-download reference. The wrong-offset controls scored 0.895 and 0.802. The range requests transferred 858,215 and 723,043 HTTP response-body bytes against 4,370,431 for the full input.
- [x] Compare a deep public Twitch seek using both implementations. At 01:45:00–01:45:06 in VOD `2946927059`, the Studio path received 11,422,272 bytes in 7.845 seconds. The production CPU helper received 9,889,993 bytes in 4.625 seconds. Both ran in the same local worker container and wrote 2,371,621 bytes of decodable 720p MP4 with audio and 6.016016 seconds of duration. An independently fetched 12-second window starting at 01:44:57 provided the comparison frame. Both scored 0.986828 SSIM at the matching offset and 0.773280 at the earlier control. Network counters include metadata and protocol overhead. This single comparison uses no full archive download and does not measure Modal performance.
- [ ] Verify the actual duration round-up at hosted admission when the account has exactly the selected number of seconds left. The benchmark output probes at seven billable seconds under the existing MP4 rule. Show a clear quota outcome and verify retry does not reserve the difference twice.
- [ ] Repeat with one broadcaster-authorized Twitch recording or a creator-provided export. Measure bytes, clip boundary alignment and duration accounting before enabling hosted import.
- [x] Add an offline-verifiable source preparation helper in `saas/workers/twitch_source.py`. Accept a canonical Twitch VOD ID and a verified preview duration, prepare an MP4 in scratch storage with a download timeout, and probe the resulting streams, size and duration before returning it. Verified valid and truncated media, unsupported input and over-limit durations in the local worker image with a simulated download.
- [ ] With an authorized media path, persist an import associated with the workspace, creator, provider video ID and retry key. Reserve import capacity before starting the background worker and settle usage only once at recorded job admission. Handle cancelled imports and storage cleanup. Stage media privately in R2, verify bytes and duration, and submit the ready source through existing FastAPI job admission. The current Modal render worker can then use the same path as an upload.
- [ ] Use a consenting test creator to verify reserved seconds, repeated submission, storage failure, workspace isolation, published clips, and playback. Continue offering the existing MP4 upload while the provider path is being verified.
