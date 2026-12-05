# XOclip loading details

**Investigation date** 2026-12-05  
**Environment** Signed-in Chromium, normal dashboard traffic through port `8769`.  
**Status** Causes documented and fixes proposed. [R4 in the execution plan](EXECUTION.md#r4-keep-home-project-clips-and-creator-tabs-usable-during-navigation) tracks implementation and review.

## What users experience

All Videos and repeated opens of a cached project can feel fast. The first open of a video's clips can pause on a loading state. Creator Clips, Setup, and Activity can show the loading state again every time the user switches tabs. A hard refresh on Home can take several seconds before real project cards appear.

Two issues account for most of the reproduced wait. The default upstream returns `404` for the new bootstrap route, so the browser runs the legacy workspace-and-jobs sequence. Separately, Creator tab clicks reload the entire page, clearing the browser's in-memory query cache and forcing that sequence to start again. On a project with no cached detail, one slow API response delays the clip cards even when navigation itself is fast.

## Measured in Chromium

These are individual wall-clock observations from the signed-in run. Request TTFB is measured from that request's start. The action times below run from refresh or click to the visible content listed. These samples do not establish percentiles or capacity under load.

| Action | Time | What the trace showed |
| --- | ---: | --- |
| Hard refresh Home → real project cards | 7,888 ms | HTML TTFB was 1 ms. Config took 234 ms to first byte, bootstrap returned 404 at 294 ms, the fallback workspace POST took 3,862 ms, and the jobs read then took 3,103 ms. |
| First project open from Home → clip cards | 2,349 ms | The same document stayed open. The project detail API took 2,289 ms to first byte. |
| Reopen the same project → clip cards | 76 ms | Same document and zero API reads in this observation. |
| Return to Home with warm cache | 63–84 ms | The document stayed open and already-loaded cards returned. |
| Warm All Videos → existing cards | 24 ms | Same document. No API responses arrived during this transition. |
| Warm sidebar entry → Creator tabs | 44 ms | Same document. The creator-filtered jobs read then took 2,226 ms to first byte. |
| Creator → Setup controls | 7,408–8,411 ms | Both visits triggered a document reload and the workspace and creator startup sequence. |
| Creator → Clips content | 11,456 ms | The document reloaded before the creator-scoped view could show content. |
| Creator → Activity content | 9,438 ms | The document reloaded and Activity needed a creator-filtered jobs read. Earlier samples showed the header and tabs at 7,908 and 7,917 ms. |

The five Creator tab clicks in the initial loop all loaded a new document. The follow-up Clips and Activity samples also loaded new documents. The follow-up used selectors for actual content or the confirmed empty state. [Dated trace summary](PROGRESS.md#home-project-and-creator-navigation-investigation)

## Why it happens

| Confirmed problem | Where it happens | Effect |
| --- | --- | --- |
| The optimized API is still behind the canary | [nginx upstream selection](../deploy/nginx-local-creator.conf#L50) and [bootstrap fallback](../saas/web/features/staging/hosted-library.ts#L35) | Normal 8769 traffic uses the older upstream. The EU opt-in applies to reads. A bootstrap 404 leads to a personal-workspace POST and then the needed library read. |
| Creator tabs break client-side navigation | [Creator tab links](../saas/web/features/creators/local-creator-workspace.tsx#L164) and [Activity project links](../saas/web/features/creators/local-creator-setup.tsx#L471) | Plain links create a new document. Session startup, the workspace read or fallback, and the creator list can recur. Activity adds a creator-filtered jobs read. Setup can render from the already authorized creator record once it is available. |
| Uncached clip detail blocks the first clip cards | [Project route](../saas/web/features/projects/local-videos.tsx#L332), [completed-card prefetch](../saas/web/features/projects/local-videos.tsx#L561), and [shared detail query](../saas/web/features/staging/hosted-library.ts#L179) | Hover or keyboard focus can warm detail. A quick click, touch, or direct open can reach the project before the query has data. The measured cache hit shows what the same route can do when detail is available. |
| Clip cards and clip playback have different critical paths | [Clip Inspector](../saas/web/features/projects/project-detail.tsx#L449) and [earlier player trace](PROGRESS.md#eu-rollout-verification) | Project detail provides the cards. The first frame also needs a valid preview grant and a media response. An earlier trace recorded duplicate links calls. Reproduce that separately on the matched release before changing the fallback. |

The difference between a 1 ms document response and nearly 8 seconds to Home cards shows where this run spent time. These traces establish the browser waits and request order. They do not split the old API's first-byte time between ingress, authentication, and database work.

## First sign-in, returning users, and 100 active sessions

XOclip stores each account's data in its authorized workspace on shared PostgreSQL. [The bootstrap handler](../saas/api/bootstrap.py#L33) reads the signed-in account's bounded dashboard snapshot. [Workspace provisioning](../saas/data/workspaces.py#L27) is idempotent and can create the personal workspace and membership when absent. On the intended path, an existing account makes zero provisioning writes. A new account without a workspace can provision once, then retry bootstrap. The composer, navigation, and onboarding controls can appear while that resolves. Show an empty library once the authenticated response confirms it.

The [query client](../saas/web/features/staging/hosted-query.tsx#L8) is scoped to the signed-in account. Its default freshness window is 30 seconds, and unused queries are retained for five minutes. A fresh document or a return after days still needs session restoration and a snapshot. Within a session, keep known content visible while it revalidates. Keep private responses out of shared caches and signed playback URLs out of durable browser storage.

A 100-session test should use a realistic mix of hard starts, cached navigation, project reads, Creator tabs, writes, and active-job polling. For scale, 100 active tabs making one polling request every three seconds would add about 33 requests per second before any clicks. That is a workload assumption. Measure the actual request mix, API p95, timeouts, database checkout, and browser time to content. Verify that one account can never see another account's data. Include a render backlog to check that browsing, saving and playing existing clips remain usable. [Capacity runbook](CAPACITY.md) · [Traffic test plan](EXECUTION.md#r3-measure-dashboard-capacity-separately-from-video-processing)

## What to do, in order

1. **Finish the paired baseline.** On the same authorized account, compare normal 8769 with the EU read canary. Cover repeated Home and Creator navigation, direct URLs, touch without hover, and a return after the freshness window. Record time to shell, real cards or controls, loading duration, document resets, and per-request timing. Preserve the existing [promotion and rollback checks](EXECUTION.md#r2-promote-the-matched-release-on-port-8769).
2. **Preserve Creator navigation and reuse data.** Replace the Creator tab and Activity project anchors with Next Link. Keep deep links, keyboard access, and Back/Forward. Share the creator-scoped first-page jobs query across Clips and Activity. Render Setup from the authorized creator query. A fresh-cache tab switch should cause zero document reloads and zero repeated config, bootstrap, creator-list, or duplicate creator-jobs reads.
3. **Make project opens work on quick click and touch.** Share the same detail query key and options for prefetch and rendering. Use the authorized list row to show the project header immediately. Keep known clip cards during revalidation. Test a bounded likely-project prefetch only if trace data shows a remaining gap and request-count tests show headroom. Fetch transcripts, render options and media bytes on demand. A valid inline preview should make zero separate link requests. Exercise expiry and a failed fallback.
4. **Verify first use and long-absence returns.** Test an established account and an empty authenticated account or isolated fixture. Measure config, bootstrap, provisioning, and first content individually. The established account should make zero provisioning POSTs. A missing personal workspace should need one successful provisioning path. Fix whichever dependency still blocks content on the matched release.
5. **Review and verify on the production export.** Add held-response regressions to the existing Playwright suites and run desktop and touch cases. Require **under 200 ms p75 to usable content on warm same-account transitions** and **under 300 ms p95 for warm interactive API responses** when testing rollout capacity. Record cold loads and first decoded frame separately. Run the 100-session profile and leave later capacity claims open until they are tested. [Detailed acceptance checks](EXECUTION.md#r4-keep-home-project-clips-and-creator-tabs-usable-during-navigation)

## Published patterns and the XOclip decision

- Next.js prefetches route assets. TanStack Query separately warms the actual application data, using the same query key when navigation renders the destination. [Next.js prefetching](https://nextjs.org/docs/app/guides/prefetching) · [TanStack Query prefetching](https://tanstack.com/query/latest/docs/framework/react/guides/prefetching)
- Figma starts with the visible page or frame and warms likely destinations. Linear keeps workspace data on the client and applies background updates. Their published designs favor fast access to the data the user needs next. [Figma engineering](https://www.figma.com/blog/speeding-up-file-load-times-one-page-at-a-time/) · [Linear engineering](https://linear.app/now/rebuilding-delta-sync-read-path)
- OpusClip is a benchmark for how quick switching should feel. Its public materials describe projects and workspaces. Its private loading implementation is unverified. [OpusClip workspace](https://www.opus.pro/team-workspace)

Keep the existing static export, FastAPI, and TanStack Query. Prioritize client-side navigation, targeted prefetch, preserved data during refresh, and the matched regional API. Consider durable client metadata or a broader sync system only if the measured hard-revisit gap persists after those changes.

**Verification still open** Full paired EU route matrix, new-account and long-absence checks, default promotion, and the 100-session test. The browser investigation and this report made no application or routing changes.
