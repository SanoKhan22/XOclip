# Frontend and backend connection: debug analysis

Written 2026-12-02 from the running system. This records what was measured, not what was assumed. Every
claim below has the command or the file line that produced it, so the next person can re-run it.

**The short version.** `saas/web` and `saas/api` are both real and both work. They are not joined. The
frontend you designed is present and unchanged, but in cloud mode its actions are rendered `disabled`, and
most of them have no backend endpoint at all. The cloud viewer shows your cards; it cannot act on them.

---

## 1. Where the data actually comes from

`saas/web/app/videos/page.tsx` picks a path from a build-time flag:

```tsx
if (process.env.NEXT_PUBLIC_XOCLIP_HOSTED_PILOT === "1") return <DashboardVideos hosted />;
if (process.env.NEXT_PUBLIC_XOCLIP_LOCAL_RESULTS === "1") return <DashboardVideos />;
notFound();
```

The export served on `127.0.0.1:8769` was built at 03:13 with the hosted flag, confirmed by
`grep -o 'Sign in with Google' saas/web/out/videos/index.html`, which matches. So the port asks Supabase and
Modal, not Studio, and the Studio workspace holding the five jobs and thirteen clips is not what it reads.

### The same component serves both modes

`DashboardVideos` takes a `hosted` prop and branches inside its render functions. The number of hosted
branches in shared components:

| File | Lines mentioning `hosted`, `hostedMedia` or `cloudPending` |
|---|---|
| `features/projects/local-videos.tsx` | 30 |
| `features/projects/project-detail.tsx` | 29 |
| `features/library/card-actions.tsx` | 14 |
| `features/home/local-home.tsx` | 14 |

`renderVideo` alone forks into two different products:

```tsx
function renderVideo(job: LocalJob, inCollection?: string) {
  if (hosted) return <div>
    <VideoCard job={job} hosted onOpen={...} />
    <div className="library-save-row"><VideoCardMarks ... cloudPending /></div>
  </div>;
  return (/* the full local action row */);
}
```

This is why the two halves drift. There is no single implementation to keep honest.

### The shell still mounts a Studio provider in cloud mode

`workspace-shell.tsx` wraps every page in `LocalCreatorsProvider`, which fetches `/api/creators` from
Studio. In cloud mode the creator sidebar is therefore populated from Studio while the video list comes from
Supabase.

---

## 2. Why your clip actions do nothing

This is the specific complaint: the clip cards show Download, Copy, Post, heart, folder and Delete, and none
of them respond.

`project-detail.tsx` passes a flag:

```tsx
<ClipCardActions cloudPending={Boolean(hostedMedia)} ... />
```

`card-actions.tsx` reads it and disables everything:

```tsx
<fieldset className="contents" disabled={cloudPending} title={cloudPending ? "Connecting to cloud" : undefined}>
```

Measured: **14** `cloudPending` references, and **8** user-visible "Connecting to cloud" tooltips.

So the controls are not missing. They are deliberately `disabled`, and the tooltip says "Connecting to
cloud", which implies they will start working shortly. They will not: there is no endpoint behind them.
A disabled control with a hopeful label is worse than a hidden one, because it reads as a bug rather than a
limit.

The same applies to video cards: `VideoCardMarks` takes `cloudPending` and disables heart, folder, Download
clips, Delete and the menu items.

---

## 3. What is actually missing in the backend

`saas/api` is a narrow slice of the product. The full set of routes it serves:

```
GET    /v1/me
GET    /v1/me/profile
GET    /v1/me/processing-usage
POST   /v1/workspaces/personal
GET    /v1/workspaces/{workspace_id}
POST   /v1/workspaces/{ws}/jobs
GET    /v1/workspaces/{ws}/jobs
GET    /v1/workspaces/{ws}/jobs/{job_id}
POST   /v1/workspaces/{ws}/jobs/{job_id}/cancel
GET    /v1/workspaces/{ws}/jobs/{job_id}/clips
GET    /v1/workspaces/{ws}/jobs/{job_id}/clips/{clip_id}/links
POST   /v1/workspaces/{ws}/uploads
GET    /v1/workspaces/{ws}/uploads/{upload_id}
POST   /v1/workspaces/{ws}/uploads/{upload_id}/parts/{number}
POST   /v1/workspaces/{ws}/uploads/{upload_id}/finalize
GET    /v1/ops/admission
PUT    /v1/ops/admission
GET    /v1/ops/jobs/{job_id}
GET    /healthz
```

Against the controls in the frontend:

| UI capability | Backend endpoint | State |
|---|---|---|
| Upload a video | `POST /v1/workspaces/{ws}/uploads` and its parts | **works** |
| List jobs | `GET /v1/workspaces/{ws}/jobs` | **works** |
| One job and its stage | `GET .../jobs/{job_id}` | **works** |
| List a job's clips | `GET .../jobs/{job_id}/clips` | **works** |
| Get a clip's signed URLs | `GET .../clips/{clip_id}/links` | **works** |
| Cancel a job | `POST .../jobs/{job_id}/cancel` | exists, no UI caller |
| Processing allowance | `GET /v1/me/processing-usage` | **works** |
| Profile | `GET /v1/me/profile` | **works** |
| Creators: list, create, edit, delete | — | **absent** |
| Live: start, stop, manual clip | — | **absent** |
| Collections and favourites | — | **absent** |
| Notifications | — | **absent** |
| Posting queue and posting accounts | — | **absent** |
| Clip edit and re-render | — | **absent** |
| Library delete and ZIP | — | **absent** |
| AI calls and tokens | — | **absent** (only processing allowance exists) |

Roughly eight feature areas of the frontend have no backend counterpart. That is a coverage gap, not a
wiring mistake, and it cannot be fixed from the frontend.

---

## 4. Two defects in the proxy, independent of the above

Measured through `127.0.0.1:8769`. A `401` means nginx forwarded the request and FastAPI rejected the
missing token, which is correct behaviour. A `404` means nginx refused the path and never forwarded it.

| Path | Through the proxy | Reading |
|---|---|---|
| `/v1/me/profile` | 401 | forwarded |
| `/v1/me/processing-usage` | 401 | forwarded |
| `/v1/workspaces/personal` | 401 | forwarded |
| `/v1/workspaces/{ws}/jobs` | 401 | forwarded |
| `/v1/workspaces/{ws}/jobs/{id}` | 401 | forwarded |
| `/v1/workspaces/{ws}/jobs/{id}/clips` | 401 | forwarded |
| `/v1/workspaces/{ws}/uploads` | 405 | forwarded, wrong method allowed |
| **`/v1/me`** | **404** | **not mapped** |
| **`/v1/ops/admission`** | **404** | **not mapped** |

`deploy/nginx-local-creator.conf` line 53 contains only `v1/(me/(profile...`; there is no bare `/v1/me` and
no `/v1/ops` in the pattern. A comment in the file states the ops patterns are present, but they are not in
the checked-in rule that is running.

There is a second, older defect of the same shape, from the migration work rather than the cloud work:
`PUT /api/creators/{id}` returns nginx's own 404 on 8769 and 200 when sent straight to 8768. Creator Setup
saves nothing through the proxy. Creator avatars (`/api/creators/{id}/avatar`) fail the same way.

---

## 5. Documentation that does not match the code

`docs/CLOUD-FRONTEND-AUDIT.md` line 30 lists `../saas/web/features/staging/hosted-job-review.tsx` as a
source file. That file does not exist. The staging directory holds:

```
hosted-dashboard.tsx   61 lines
hosted-library.ts     139 lines
hosted-ops.tsx        146 lines
hosted-profile.ts      35 lines
hosted-session.ts     131 lines
staging-client.ts      79 lines
```

The job review in cloud mode is `CloudProject`, defined inside `project-detail.tsx`, not a separate hosted
file. The audit also says "Send feedback currently only closes the menu", which was true before commit
`7ccbc3f` and is now out of date.

These matter because the audit is the document both agents are working from.

---

## 6. Why the Studio work is unaffected but invisible here

The migration slices ported Studio's dashboard and are backed by Studio's own API. They pass 248 browser
checks with the local flag set. With the hosted flag set, none of that code path runs.

So "the migration was fine" and "cloud mode does nothing" are both true. They are different applications
sharing a component tree.

---

## 7. What I would do

Ordered by cost, cheapest and most honest first.

**Step 1 — stop implying the buttons work.** In cloud mode, hide the controls that have no endpoint instead
of disabling them, and show one line where the clip actions were:

> Cloud preview: downloading works. Editing, posting and library actions need the Studio backend.

This removes the impression that your UI was skipped. It was not; it is present and deliberately switched
off.

**Step 2 — prove one path works end to end.** Download is the one clip action with a real endpoint
(`clips/{clip_id}/links`). Wire that single button to the signed URL and verify it with a real file. One
working path is worth more than eight disabled ones, and it proves the connection.

**Step 3 — fix the two proxy mappings.** `/v1/me` and `/v1/ops/*`, plus the `405` on uploads. Small, and it
unblocks the profile and ops screens.

**Step 4 — decide the direction, and write it down.** Either the backend grows the eight missing areas, or
the frontend is cut to what the backend serves. Until that is decided, both sides keep building toward
different finish lines. The route table in section 3 is the artefact to decide against.

---

## 8. What I should have done differently

Recorded plainly so the same thing is not repeated.

1. **The migration validated against stubs.** My browser checks intercept `/api/creators/sample-one`, so a
   route that returns nginx 404 in reality passed in the test. Creator Setup has never been exercised
   against the live proxy. Fixtures prove the component, not the connection.
2. **Two implementations in one file.** `if (hosted)` branches inside render functions let the cloud path
   rot without any test noticing. Separate components would have made the gap visible.
3. **Disabled instead of hidden.** It hid a coverage gap behind a tooltip that promised a fix.
4. **I did not verify the audit's file references** before working from it.
