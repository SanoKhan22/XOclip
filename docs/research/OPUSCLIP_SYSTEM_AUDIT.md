# OpusClip system audit

**Scope.** Authorized Chromium session on 2026-12-05. This report describes browser-observed behavior and public documentation. Private identifiers, credentials, signed query values, account data, media URLs that grant access, and request body values are omitted. Timings are individual observations. Network captures record visible API behavior and do not establish the vendor's internal implementation.

## 1. Executive architecture map

The signed-in browser ran on `clip.opus.pro` and made separate requests to `api.opus.pro`. The app loaded route-specific and shared requests for login, workspace context, credit balance, client feature access, social accounts, and projects. The media upload used a vendor API followed by direct Google Cloud Storage requests. Frontend framework details, private persistence technology, workers and queue implementation remain unverified. The public integration API documents creating a project using `videoUrl` and optional curation and import preferences. [Public API](https://www.opus.pro/api)

## 2. Route and navigation inventory

The signed-in rail exposed Home, My Projects, Asset Library, Calendar, and Analytics. It also exposed Profile, Add credits, and Invite members. The sweep used direct page navigations and a short observation window. DOMContentLoaded is earlier than the first usable content and some requests from a previous page can finish at a navigation boundary.

| Route | Surface | DOMContentLoaded |
| --- | --- | ---: |
| `/dashboard` | Home | 590 ms |
| `/projects` | My Projects | 473 ms |
| `/brand-kits` | Asset Library / Brand Kits entry | 418 ms |
| `/auto-post/calendar` | Post Calendar | 422 ms |
| `/analytics` | Analytics | 418 ms |

## 3. Module-by-module deep dive

### Global shell, workspace and project reads

Repeated reads included organization credits, client access rules, identity, subscriptions, social-account status and project lists. The browser also loaded localization resources. An HTTP POST in this table is the observed method. The method alone cannot establish whether a request mutates durable state.

| Method and route | Status | First observed TTFB | Query field names |
| --- | ---: | ---: | --- |
| `GET /api/auto-import` | 200 | 263 ms | `platform`, `needPopupFlag` |
| `GET /api/campaigns` | 200 | 334 ms | `q` |
| `GET /api/client-access-control` | 200 | 334 ms | `q` |
| `GET /api/clip-projects` | 200 | 335 ms | `page`, `pageSize`, `q`, `sortField`, `sortOrder` |
| `GET /api/collections` | 200 | 271 ms | `q` |
| `GET /api/curated-clips/like-clips` | 200 | 271 ms | `q`, `pageNum`, `pageSize` |
| `GET /api/login-users` | 200 | 335 ms | `q` |
| `GET /api/org-credits` | 200 | 342 ms | `q` |
| `GET /api/orgs/mine/storage-quota` | 200 | 327 ms |  |
| `GET /api/project-channels` | 200 | 335 ms |  |
| `GET /api/project-playlists` | 200 | 335 ms |  |
| `GET /api/social-accounts` | 200 | 335 ms | `q` |
| `GET /api/social-accounts/health-check` | 200 | 334 ms | `q` |
| `GET /api/subscription-coupons` | 200 | 335 ms | `q` |
| `GET /api/subscription-plans` | 200 | 337 ms |  |
| `GET /api/subscriptions` | 200 | 336 ms | `q` |
| `GET /api/user-guide-use-records` | 200 | 335 ms |  |
| `GET /api/video-upscaling-tasks` | 200 | 335 ms | `q` |
| `POST /api/clip-projects/count` | 201 | 327 ms |  |
| `POST /api/login-users/check-login-identity` | 201 | 337 ms |  |
| `POST /api/org-members/prepare-assembled-basic-info` | 201 | 307 ms | `sw` |
| `POST /api/subscriptions/payment-method-currency-operation` | 201 | 300 ms |  |

The observed response wrappers include `data.userOrgs` for organization bootstrap, `data.credits` for the balance, `data.list`, `data.total`, and `data.limit` for collections, and `data.shouldBlock`, `data.tzClass`, `data.decisionQuality`, and `data.detail` for an access-control request. The captured Brand Templates response was an array. Its item keys included `preferences`, `customizedTemplate`, `templateId`, `orgId`, `isDefault`, `presetId`, `status`, and `headVersion`. This is a response-shape observation, with no attempt to infer private flag values or permission rules.

### Home and local ingestion

The dashboard exposes link entry, Upload, Edit video, and Get clips in 1 click. The local fixture was a 13,064,510-byte MP4. Selecting the file initiated upload before the project submission step. Its source form exposed optional SRT and a processing timeframe control.

| Step | Request | Status | TTFB | Evidence |
| --- | --- | ---: | ---: | --- |
| 507 ms | `POST api.opus.pro/api/upload-links-v2` | 201 | 231 ms |  |
| 878 ms | `GET api.opus.pro/api/orgs/mine/storage-quota` | 200 | 185 ms |  |
| 941 ms | `POST storage.googleapis.com/ext.gcs.opus.pro/upload/:org/:user/:upload/:object` | 201 | 192 ms | sec-ch-ua-platform, referer, user-agent, sec-ch-ua, content-type, sec-ch-ua-mobile, x-goog-resumable · Response headers location, content-length, content-type, x-guploader-uploadid |
| 7915 ms | `PUT storage.googleapis.com/ext.gcs.opus.pro/upload/:org/:user/:upload/:object` | 200 | 6305 ms | sec-ch-ua-platform, referer, user-agent, sec-ch-ua, sec-ch-ua-mobile, content-range · Content-Range `bytes 0-13064509/13064510` · Response headers x-goog-stored-content-length, content-length, content-type, x-guploader-uploadid |
| 8281 ms | `PUT storage.googleapis.com/ext.gcs.opus.pro/upload/:org/:user/:upload/:object` | 200 | 183 ms | sec-ch-ua-platform, referer, user-agent, sec-ch-ua, content-type, sec-ch-ua-mobile, content-range · Content-Range `bytes */*` · Response headers x-goog-stored-content-length, content-length, content-type, x-guploader-uploadid |

Local upload initiation schema, with field values omitted.

```json
{
  "body": {
    "type": "string",
    "usecase": "string",
    "supportsMultipart": "boolean",
    "fileSizeBytes": "number"
  },
  "response": {
    "url": "string",
    "uploadId": "string",
    "cdnUrl": "string",
    "gsUrl": "string",
    "useAmount": "number",
    "totalAmount": "number",
    "dnsUrl": "string",
    "contentType": "string",
    "requiredHeaders": {
      "x-goog-resumable": "string",
      "Content-Type": "string"
    }
  }
}
```

### Project creation, external metadata and credits

The two authorized submission POSTs both returned HTTP 201 and a project with `stage: QUEUED`. The library then refreshed. The displayed credit balance was **90 → 88 → 86** across those submissions. That is a four-credit observed change, two after each submission. This cannot tell whether credits were reserved or finalized internally, how rounding works in general, or whether failures refund them.

| Action | Route | Status | Request TTFB |
| --- | --- | ---: | ---: |
| Local upload project creation | `POST /api/clip-projects` | 201 | 1,730 ms |
| YouTube source metadata | `POST /api/source-videos` | 201 | 4,597 ms |
| YouTube project creation | `POST /api/clip-projects` | 201 | 713 ms |
| Link configuration allowance read | `GET /api/credit-allowances` | 200 | 246 ms |

The external metadata request carried `videoUrl`. The response included `data.resolution`, `durationMs`, `videoLanguage`, `thumbnailUrl`, `sourcePlatform`, `title`, `sourceId`, and `sourceInfoList`. Both creation requests used `videoUrl`. The local form additionally sent `uploadedVideoAttr.title` and `durationMs`, explicit caption/aspect options, and upload analytics fields. The external form sent empty render preferences and upload analytics objects in this run.

Test A request schema, with values omitted.

```json
{
  "videoUrl": "string",
  "importPref": {
    "sourceLang": "string"
  },
  "curationPref": {
    "model": "string",
    "clipDurations": {
      "count": 1,
      "item": {
        "count": 2,
        "item": "number"
      }
    },
    "skipSlicing": "boolean",
    "skipCurate": "boolean",
    "genre": "string",
    "customPrompt": "string",
    "enableAutoHook": "boolean"
  },
  "uploadedVideoAttr": {
    "title": "string",
    "durationMs": "number"
  },
  "renderPref": {
    "enableCaption": "boolean",
    "layoutAspectRatio": "string"
  },
  "brandTemplateId": "string",
  "analyticsCtx": {
    "trigger": "string",
    "entryType": "string",
    "entryPoint": "string",
    "enable_upload_bg": "boolean",
    "uploaded": {
      "size": "string",
      "duration": "string",
      "type": "string"
    },
    "freeTrialCredit": "string"
  }
}
```

Test B request schema, with values omitted.

```json
{
  "videoUrl": "string",
  "importPref": {
    "sourceLang": "string"
  },
  "curationPref": {
    "model": "string",
    "clipDurations": {
      "count": 1,
      "item": {
        "count": 2,
        "item": "number"
      }
    },
    "skipSlicing": "boolean",
    "skipCurate": "boolean",
    "genre": "string",
    "customPrompt": "string",
    "enableAutoHook": "boolean"
  },
  "renderPref": {},
  "brandTemplateId": "string",
  "analyticsCtx": {
    "trigger": "string",
    "entryType": "string",
    "entryPoint": "string",
    "enable_upload_bg": "boolean",
    "uploaded": {},
    "freeTrialCredit": "string"
  }
}
```

Project-create response, top-level fields shared by both tests. Nested objects can differ by source and render preferences.

```json
{
  "id": "string",
  "sourcePlatform": "string",
  "sourceId": "string",
  "sourceInfo": {
    "type": "string",
    "videoId": "string",
    "title": "string",
    "thumbnailUrl": "string",
    "durationMs": "number",
    "publishAt": "string"
  },
  "userId": "string",
  "orgId": "string",
  "productTier": "string",
  "stage": "string",
  "model": "string",
  "isPrivate": "boolean",
  "importPref": {
    "hasScreenplay": "boolean",
    "enableUnifiedGenre": "boolean"
  },
  "curationPref": {
    "model": "string",
    "clipDurations": {
      "count": 1,
      "item": {
        "count": 2,
        "item": "number"
      }
    },
    "skipSlicing": "boolean",
    "skipCurate": "boolean",
    "genre": "string",
    "customPrompt": "string",
    "enableAutoHook": "boolean",
    "disableJudgeModel": "boolean",
    "disableSwitchModel": "boolean",
    "countScaler": "number"
  },
  "renderPref": {
    "skipReframe": "boolean",
    "enableWatermark": "boolean",
    "enableAutoLayout": "boolean",
    "enableFillLayout": "boolean",
    "enableFitLayout": "boolean",
    "fitLayoutCropRatio": "string",
    "enableSplitLayout": "boolean",
    "enableThreeLayout": "boolean",
    "enableFourLayout": "boolean",
    "enableScreenLayout": "boolean",
    "enableVisualHook": "boolean",
    "enableCrop": "boolean",
    "layoutAspectRatio": "string",
    "enableCaption": "boolean",
    "enableCaptionAnimation": "boolean",
    "captionAnimation": {
      "name": "string",
      "templateUrl": "string",
      "fonts": {
        "count": 1,
        "item": "object"
      }
    },
    "captionStyle": "string",
    "captionPosition": "string",
    "enableHighlight": "boolean",
    "enableEmoji": "boolean",
    "enableUppercase": "boolean",
    "highlightColor": {
      "primary": "string",
      "secondary": "string"
    },
    "font": {
      "size": "string",
      "numericalSize": "number",
      "color": "string",
      "stroke": {
        "enabled": "boolean",
        "color": "string",
        "width": "number"
      },
      "style": {
        "count": 1,
        "item": "string"
      },
      "textDecoration": "string",
      "family": "string",
      "shadow": {
        "enabled": "boolean",
        "color": "string",
        "x": "number",
        "y": "number",
        "blur": "number"
      },
      "type": "string"
    },
    "screenOverlays": {
      "count": 0,
      "item": null
    },
    "sceneDetThresh": "number",
    "reduceFakeFace": "boolean",
    "brandTemplateId": "string",
    "disableFitBackgroundBlur": "boolean",
    "autoHeadline": {
      "enabled": "boolean"
    }
  },
  "storageSize": "number",
  "storageExpireAt": "string",
  "storageStatus": "string",
  "createdAt": "string",
  "updatedAt": "string",
  "title": "string",
  "projectId": "string",
  "visibility": "string",
  "permissions": {
    "count": 3,
    "item": "string"
  },
  "promptRecommendations": {
    "count": 0,
    "item": null
  }
}
```

### Active job polling

The browser made repeated `GET /api/cluster-jobs/:project/progress` requests. Project list refresh was also present. The list still showed `QUEUED` in some snapshots while the dedicated progress route showed `PROCESSING`. These fields represent separate responses. The progress payload carried `status`, `posInQueue`, `progress` as a fraction, `targetDeliveryAt` as a string, and `_detail.initiatedAt`. The following table preserves all captured dedicated progress samples from the initial listener, deduplicated only by response occurrence. Tabs can poll a project created in the other tab, so job assignment uses the project identifier internally.

| Test | Capture elapsed | Status | Progress | TTFB |
| --- | ---: | --- | ---: | ---: |
| A | 2717 ms | PROCESSING | 0.1947% | 222 ms |
| A | 3719 ms | PROCESSING | 4.9607% | 276 ms |
| A | 5755 ms | PROCESSING | 5.6205% | 234 ms |
| A | 9137 ms | PROCESSING | 8.2662% | 224 ms |
| A | 11092 ms | PROCESSING | 8.9787% | 322 ms |
| B | 13603 ms | PROCESSING | 0.3941% | 251 ms |
| B | 14683 ms | PROCESSING | 0.8012% | 331 ms |
| A | 14691 ms | PROCESSING | 10.3042% | 359 ms |
| A | 14994 ms | PROCESSING | 10.4031% | 638 ms |
| B | 18764 ms | PROCESSING | 2.2785% | 240 ms |
| B | 20093 ms | PROCESSING | 2.7553% | 223 ms |
| A | 20101 ms | PROCESSING | 12.1417% | 214 ms |
| A | 20380 ms | PROCESSING | 12.2319% | 368 ms |
| B | 24075 ms | PROCESSING | 4.1449% | 298 ms |
| B | 25716 ms | PROCESSING | 4.7048% | 347 ms |
| A | 25722 ms | PROCESSING | 13.9111% | 342 ms |
| A | 26124 ms | PROCESSING | 14.0245% | 735 ms |
| B | 29879 ms | PROCESSING | 6.0926% | 791 ms |
| A | 31632 ms | PROCESSING | 15.6312% | 474 ms |
| B | 31684 ms | PROCESSING | 6.6790% | 531 ms |
| A | 32166 ms | PROCESSING | 15.7805% | 615 ms |
| B | 35392 ms | PROCESSING | 7.8594% | 507 ms |
| A | 37605 ms | PROCESSING | 17.2222% | 533 ms |
| B | 37663 ms | PROCESSING | 8.5539% | 526 ms |
| A | 38102 ms | PROCESSING | 17.3601% | 924 ms |
| B | 40865 ms | PROCESSING | 9.5356% | 462 ms |
| A | 43551 ms | PROCESSING | 18.6805% | 534 ms |
| B | 43555 ms | PROCESSING | 10.3296% | 466 ms |
| A | 44070 ms | PROCESSING | 18.8154% | 956 ms |
| B | 46316 ms | PROCESSING | 11.1222% | 444 ms |
| A | 49373 ms | PROCESSING | 20.0346% | 431 ms |
| B | 49652 ms | PROCESSING | 12.0794% | 417 ms |
| A | 49797 ms | PROCESSING | 20.1257% | 719 ms |
| B | 51845 ms | PROCESSING | 12.6724% | 521 ms |
| A | 55102 ms | PROCESSING | 21.2384% | 402 ms |
| B | 55397 ms | PROCESSING | 13.6487% | 388 ms |
| A | 55504 ms | PROCESSING | 21.3224% | 700 ms |
| B | 57270 ms | PROCESSING | 14.1274% | 416 ms |
| A | 60782 ms | PROCESSING | 22.3457% | 361 ms |
| B | 61079 ms | PROCESSING | 15.1303% | 362 ms |
| A | 61150 ms | PROCESSING | 22.4146% | 635 ms |
| B | 62553 ms | PROCESSING | 15.5064% | 270 ms |
| A | 66197 ms | PROCESSING | 23.3240% | 221 ms |
| A | 66485 ms | PROCESSING | 23.3606% | 328 ms |
| B | 66502 ms | PROCESSING | 16.4815% | 228 ms |
| B | 67813 ms | PROCESSING | 16.8019% | 250 ms |
| A | 71699 ms | PROCESSING | 24.2450% | 317 ms |

In a second three-minute capture, the browser initially showed 1 of 2 projects ready and continued polling Test B. The table keeps every dedicated progress response and project list response from that window. Elapsed time is measured from the start of this second capture.

| Capture elapsed | Request | Exposed state | Progress | TTFB |
| ---: | --- | --- | ---: | ---: |
| 588 ms | `GET /api/cluster-jobs/:project/progress` (B) | PROCESSING | 47.4245% | 613 ms |
| 4,833 ms | `GET /api/cluster-jobs/:project/progress` (B) | PROCESSING | 48.4405% | 619 ms |
| 6,051 ms | `GET /api/cluster-jobs/:project/progress` (B) | PROCESSING | 48.7173% | 443 ms |
| 9,461 ms | `GET /api/clip-projects` | QUEUED / COMPLETE | — | 518 ms |
| 10,688 ms | `GET /api/cluster-jobs/:project/progress` (B) | PROCESSING | 49.6171% | 444 ms |
| 11,600 ms | `GET /api/cluster-jobs/:project/progress` (B) | PROCESSING | 49.7736% | 540 ms |
| 13,206 ms | `GET /api/clip-projects` | QUEUED / COMPLETE | — | 656 ms |
| 16,810 ms | `GET /api/cluster-jobs/:project/progress` (B) | PROCESSING | 50.5796% | 581 ms |
| 17,385 ms | `GET /api/cluster-jobs/:project/progress` (B) | PROCESSING | 50.6578% | 780 ms |
| 22,777 ms | `GET /api/cluster-jobs/:project/progress` (B) | PROCESSING | 51.3191% | 509 ms |
| 23,326 ms | `GET /api/cluster-jobs/:project/progress` (B) | PROCESSING | 51.3782% | 930 ms |
| 24,658 ms | `GET /api/clip-projects` | QUEUED / COMPLETE | — | 631 ms |
| 28,004 ms | `GET /api/clip-projects` | QUEUED / COMPLETE | — | 454 ms |
| 28,671 ms | `GET /api/cluster-jobs/:project/progress` (B) | PROCESSING | 55.2355% | 490 ms |
| 29,122 ms | `GET /api/cluster-jobs/:project/progress` (B) | PROCESSING | 55.4207% | 786 ms |
| 34,511 ms | `GET /api/cluster-jobs/:project/progress` (B) | PROCESSING | 57.4476% | 442 ms |
| 35,001 ms | `GET /api/cluster-jobs/:project/progress` (B) | PROCESSING | 57.6241% | 868 ms |
| 39,281 ms | `GET /api/clip-projects` | QUEUED / COMPLETE | — | 452 ms |
| 40,320 ms | `GET /api/cluster-jobs/:project/progress` (B) | PROCESSING | 65.3436% | 431 ms |
| 40,760 ms | `GET /api/cluster-jobs/:project/progress` (B) | PROCESSING | 65.3436% | 755 ms |
| 43,120 ms | `GET /api/clip-projects` | QUEUED / COMPLETE | — | 275 ms |
| 46,209 ms | `GET /api/cluster-jobs/:project/progress` (B) | PROCESSING | 87.7812% | 623 ms |
| 46,526 ms | `GET /api/cluster-jobs/:project/progress` (B) | PROCESSING | 87.7812% | 755 ms |
| 51,594 ms | `GET /api/cluster-jobs/:project/progress` (B) | CONCLUDED | 100.0000% | 377 ms |
| 51,842 ms | `GET /api/cluster-jobs/:project/progress` (B) | CONCLUDED | 100.0000% | 302 ms |
| 53,906 ms | `GET /api/clip-projects` | COMPLETE / COMPLETE | — | 274 ms |
| 57,788 ms | `GET /api/clip-projects` | COMPLETE / COMPLETE | — | 240 ms |

Test A was already listed as `COMPLETE` when the second capture began reporting project lists. For Test B, the dedicated poll returned `CONCLUDED` at 100%, then both project records returned `COMPLETE` on a list refresh 2,312 ms after the first observed terminal poll. The dashboard subsequently showed 2 of 2 projects ready. A gap between capture windows prevents reporting either job’s exact submission-to-completion time or the transition timestamp for Test A. The captured interface reported the broader **Clipping** label. Downloading, transcribing, curating and rendering could not be verified as distinct exposed states.

### Projects, Brand Kit, Asset Library, Calendar and Analytics

The observed project listing used project, count, collection, playlist, channel and liked-clip routes. The list request exposed `page`, `pageSize`, `q`, `sortField` and `sortOrder`, consistent with page-based requests. Project responses exposed `storageExpireAt` and `storageStatus`. The sweep did not establish the general retention window. The Asset Library entry lands at `/brand-kits`. Calendar and Analytics are distinct screens. Analytics identifies connected YouTube and TikTok accounts as its data sources. Social account listing and health checks were observed. Connecting an account, submitting a calendar schedule and publishing are separate actions.

A separate pass opened the Profile menu and observed Subscription, Credit usage history, Language, OpusClip Thumbnail and Logout. It opened the Calendar's Schedule post entry and observed an Upload local video option. No schedule was submitted or social account connected. The Brand Kit / Asset Library surface exposed drag-and-drop controls. Its API read, `GET /api/brand-kits`, returned HTTP 200 with a 783 ms TTFB in that pass. The distinct `GET /api/brand-templates` call was observed from source configuration. UI and payload evidence do not establish the underlying asset indexing, token storage, or analytics aggregation.

Browser storage inspection counted nine session-storage keys and 32 names visible through the page's cookie interface. These numbers omit HttpOnly cookies and vary by consent and visit state. Visible local-storage names included calendar-entry UI state, analytics state and feature-evaluation cache families. Values, session-bearing names, and account-specific identifiers were excluded.

### Generated local project, clip media and editor

After the dashboard reported **2/2 projects ready**, the local test project opened at `/clip/:project`. `GET /api/clip-projects/:project` returned 200 at 329 ms TTFB. `GET /api/curated-clips` returned 200 at 279 ms and returned **five** clip objects with `id`, `archId`, `defects`, `expectedDuration`, and `sources`. `GET /api/exportable-clips` returned `data` and `total` at 468 ms. `GET /api/engine-clips/:clip` returned a `data` wrapper at 364 ms. Opening the project also triggered `POST /api/clip-projects/:project/view` with HTTP 201.

Five project preview requests to `signed-ext.cdn.opus.pro/:private-media` used byte ranges and returned **206** with `video/mp4`, at **750, 896, 911, 1,073 and 1,237 ms TTFB**. That is evidence of direct MP4 preview delivery for this project. Signed URL values and private object identifiers are omitted. The captured media path cannot establish which overlays, if any, are composed independently inside the editor.

Clicking the first **Edit clip** control opened the editor at `/editor-ux/:project.:clip`. Project detail returned 200 at 256 ms TTFB. The editor exposed Audio, B-roll, Captions, Text, Transitions, Undo, Redo, and Export controls. The browser check used a timed observation window, so its dwell time is not a measured editor-ready latency. The signed-in UI was inspected without saving an edit, dispatching an export, or fabricating an editor payload. Persistence, autosave and the full edit decision schema remain unverified.

### Generated YouTube project

Test B opened at the same project-result route. `GET /api/clip-projects/:project` returned HTTP 200 with the exact terminal project stage **`COMPLETE`** and 586 ms TTFB. `GET /api/curated-clips` returned **four** records at 579 ms TTFB. `GET /api/exportable-clips` also returned four records, at 850 ms TTFB, with `uriForPreview`, `uriForThumbnail`, `durationMs`, `timeRanges`, `title`, `description`, `hashtags`, `score`, `judgeResult`, `rank`, `screenplay`, and `renderPref`. The UI showed four clip-edit entries and four video elements. Private preview URLs and user media titles are omitted.

### Developer surface

The public site advertises OpenAPI and documents an API project-create endpoint. The public MCP reference documents project listing, transcript retrieval, clip details, editing, export, collections, and publishing tools. Those documented contracts are separate from what was observed in the dashboard. The vendor's public reference describes a 30-request-per-minute rate limit for its API and per-project webhook or email completion actions. Dashboard rate-limit headers, webhook deliveries and key-management operations were outside the observed traffic. No API key was created or disclosed. [Public API](https://www.opus.pro/api) · [Vendor API reference](https://github.com/opus-pro/opus-skills/blob/main/skills/opusclip/references/api-reference.md) · [MCP reference](https://www.opus.pro/blog/opusclip-mcp-tools-reference)

## 4. Inferred entities and relationships

The route names support an organization or workspace with members, credits, subscriptions, social accounts, projects, collections, and media. A project can contain multiple clips. A source may be referenced by an upload/session or a URL. An edit or export can refer to an existing clip. Brand configuration and reusable assets are plausible workspace entities, and calendar entries plausibly connect a clip to a social account and a scheduled time. These are conceptual relationships, without evidence for table names, indexes, database vendor, ledger transaction boundaries, or background worker placement.

## 5. UX and XOclip opportunities

The two-step upload and project submission lets the file transfer while the creator chooses settings. XOclip can compare the first visible validation, progress at each stage, and first playable result independently. Reuse shared account context on client navigation and keep billing, external account status and optional media work off the path to useful Home content where the measured traces justify it. Preserve XOclip's own product design.

The most actionable comparison for XOclip is the split between an immediate interface response and work that can take seconds or minutes. Budget a fast acknowledgement for file selection and URL paste, while measuring direct upload, source resolution, job submission, first progress and first playable clip separately. Keep source validation independent of catalog reads and expose retry states per stage. For VOD, cached source metadata and reusable project context would address the measured 4.6-second first metadata lookup. Track credit reservation, settlement and release as separate test cases in XOclip because a visible balance change cannot prove their order.

## 6. Coverage and evidence limits

| Surface | Verified | Still open |
| --- | --- | --- |
| Global shell and navigation | Five signed-in routes, workspace-related request families, profile menu and visible credit balance | Actual browser cache policy per route, comparable click-to-ready timings, subscription controls and mode switchers |
| Ingestion and processing | Two accepted and completed jobs, direct resumable GCS upload, YouTube resolution, four-credit balance change, HTTP progress polling | Full continuous trace, internal stage labels, failed-job credit behavior and other providers |
| Project and library | Project list parameters, clip result schemas and counts, signed CDN MP4 range requests | Favorite and collection mutations, transcript preview and retention rules |
| Editor | First generated clip opened and key controls inspected | EDL shape, autosave, actual export modes and rendering location |
| Brand Kit and Asset Library | Entry route, read endpoints and upload affordances | Asset saves, nested brand configuration and reuse semantics |
| Calendar and Analytics | Calendar scheduling entry, account-health read and Analytics screen | OAuth, scheduled-post commits, publication, detailed analytics data |
| Developer surface | Public API and MCP references | Signed-in API key management, live webhook deliveries and concurrency limits |

The browser exercised the two authorized submissions and opened the editor and scheduling screens. It saved no edits, created no exports, changed no brand assets, and published or scheduled no posts. The audit added a documentation file only.
