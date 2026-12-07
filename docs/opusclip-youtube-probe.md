# What OpusClip actually does with a YouTube link — measured 2026-12-07

A live probe: the owner's video `https://youtu.be/fLeJJPxua3E` was submitted to OpusClip through a signed-in
Chromium session while the network was recorded. This document reports **only what was observed**. Anything about
their internal infrastructure that could not be seen from the client is marked as such rather than guessed.

The reason for the probe: our own worker cannot download that video. The same link, through OpusClip, clipped
successfully. The question was whether they do something we do not.

## Answer in one line

**They do not have a different technique. They have different egress.** Everything visible from the browser matches
what we already do — server-side fetch, storage in their own CDN, staged progress — and the one difference that
cannot be inspected from the client is the IP the fetch is made from.

## What was observed

### 1. The preflight call

```
POST https://api.opus.pro/api/source-videos      → 201    1093 ms
```

Response:

```json
{
  "resolution": "1920x1080",
  "durationMs": 68000,
  "videoLanguage": "en",
  "thumbnailUrl": "https://signed-ext.cdn.opus.pro/import/YT_fLeJJPxua3E/source/video/thumbnail.jpg?hdnts=…",
  "sourcePlatform": "YOUTUBE",
  "title": "Best Short Motivational Speech Video - 24 HOURS - 1-Minute Motivation #2",
  "sourceId": "YT_fLeJJPxua3E",
  "sourceInfoList": []
}
```

Three things matter here:

- **`import/YT_<videoId>/source/video/thumbnail.jpg` on `signed-ext.cdn.opus.pro`.** The thumbnail is served from
  **their own CDN**, under a path keyed by the YouTube video id. That means their server fetched source material and
  stored a derivative — the same shape as our `workspaces/<ws>/sources/<id>.mp4` in R2.
- **`resolution: 1920x1080` and `videoLanguage: "en"`.** Neither is in the YouTube page's visible metadata at that
  speed. They either probed the media or used an extractor; a bare Data API key would not report resolution.
- **`sourceId` is `YT_` + the video id.** Their identity for a source is prefixed by platform, like our
  `source_kind` + `source_ref`.

### 2. Submission and staging

```
POST https://api.opus.pro/api/clip-projects          → 201
GET  https://api.opus.pro/api/cluster-jobs/P3120719e5IN/progress?ms=68000
```

Progress response:

```json
{"data":{"status":"PROCESSING","posInQueue":1,"progress":0.212,
         "targetDeliveryAt":"2026-12-07T19:43:42.837Z",
         "_detail":{"initiatedAt":"2026-12-07T19:40:05.646Z"}}}
```

- **`posInQueue: 1`** — a queue, not an immediate job.
- **`targetDeliveryAt`** — they *predict* completion and publish the estimate, which is the "ETA after calibration"
  idea in our own G1.4 contract.
- Progress climbed smoothly and the job finished at **19:42:44**, about **2 m 39 s** after submission. Our equivalent
  MP4 job took ~87 s, so the YouTube path costs them roughly the extra fetch time.

### 3. The clip itself

```html
<video src="https://signed-ext.cdn.opus.pro/media/org_…/user_…/P3120719e5IN/c.LHwybYcV0w/VIDEO_PREVIEW_-0-50040.mp4">
```

- Path shape: `media/{orgId}/{userId}/{projectId}/c.{clipId}/VIDEO_PREVIEW_-{start}-{end}.mp4`.
- Signed with `hdnts=FullPath~Expires~Signature` — time-limited, exactly the pattern we use for R2 signing.
- The clip was **00:00–00:50**, a 50 s cut from a 68 s source, rendered **9:16**.

## What this does and does not establish

**Established by observation:**

- The fetch is **server-side**. The browser never requested a YouTube media stream; only `api.opus.pro` and their CDN.
- The source is **copied into their storage**, not streamed from YouTube to the user.
- The pipeline is **queued, staged, with a predicted completion time** — the same architecture we built.
- Metadata includes resolution and language, which a metadata-only API would not provide.

**Not established — and not discoverable from a browser:**

- **Which library or service performs the extraction.** Their worker is not visible from the client.
- **What IP the fetch leaves from.** This is the entire question, and no DevTools panel can answer it.
- **Whether they send cookies.** Invisible from our side.
- **Whether they pay for residential proxies, use their own range, or use a commercial extraction vendor.** All
  three are plausible and all three are indistinguishable from here.
- **Whether their success is reliable.** One successful run proves one successful run.

## What it means for XOclip

The hypothesis that they use "something different" that we could copy is **not supported**. The observable
behaviour is the behaviour we already have. The differences that a browser cannot see are the ones that matter,
and the cheapest reading of the evidence is:

> Their pipeline is ours, run from an IP YouTube does not refuse.

This is consistent with the failure we measured on our own side: our adapter works from a fresh egress and is
refused once that IP accumulates requests, and the same video merged correctly when probed directly on Modal.

## The honest cost of closing the gap

Given they succeed where we fail, the gap is egress. That is bought, not coded:

| Approach | Cost | Risk |
| --- | --- | --- |
| Residential proxy | ~$1/GB, ~$0.10–0.40 per 20 min import at 720p section-only | Provider ranges get blocked over time |
| Cookies from a signed-in account | Free | Google may suspend the account |
| Commercial extraction API | Per request, unverified pricing | Vendor-dependent |
| User downloads and uploads | Free | None — but one extra step for the creator |

Our code already does the two things that make the proxy option cheap: it caps at 720p and downloads **only the
selected window** (`download_ranges`), so a three-hour VOD costs 20 minutes of proxy, not three hours.

## Reproduction

Signed-in Chromium on `clip.opus.pro`, fetch/XHR recorder installed before submitting, then:
`POST /api/source-videos` → `POST /api/clip-projects` → poll `/cluster-jobs/{id}/progress` → read the `<video>`
element on `/clip/{id}`. No credentials, cookies or signature values are reproduced in this document.
