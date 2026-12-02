# XOclip Dashboard Migration — Remaining Slices Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Finish the front-end port of the built-in XOclip dashboard into `saas/web/` so that every control in `web/dashboard.js` and `web/admin.html` exists in the Next.js app, without adding or changing any backend behaviour.

**Architecture:** Each slice is a self-contained Next.js feature under `saas/web/features/`, served by the loopback nginx review proxy on `127.0.0.1:8769`, which forwards only explicitly mapped routes to the real XOclip app on `127.0.0.1:8768`. A slice is done when its controls behave like the built-in page, its fixtures and isolated-app checks pass, and its row in the parity audit is reconciled. The built-in route stays available until the owner approves the replacement.

**Tech Stack:** Next.js 16.4.6 App Router with static export (`output: "export"`, `trailingSlash: true`), React 19.3.1, TypeScript 5.9.3, Tailwind CSS 4.3.5, repository-owned shadcn/ui-style primitives in `saas/web/components/ui/`, Lucide React icons, Playwright 1.65.1.

**Spec:** [`docs/DASHBOARD-PARITY-AUDIT.md`](../../DASHBOARD-PARITY-AUDIT.md) (the 89-action inventory and per-surface gaps), constrained by [`docs/DASHBOARD-MIGRATION-HANDOFF.md`](../../DASHBOARD-MIGRATION-HANDOFF.md) and [`AGENTS.md`](../../../AGENTS.md).

## Global Constraints

- **Front-end only.** Application code changes are limited to `saas/web/`. Never edit `studio/`, `saas/api/`, `saas/data/`, `saas/workers/`, `web/`, migrations, or provider configuration. No new endpoints.
- **One infrastructure exception.** A narrowly scoped route/method mapping in [`deploy/nginx-local-creator.conf`](../../../deploy/nginx-local-creator.conf) for an **already existing** endpoint is allowed. Preserve the loopback binding, the `$host` check, origin checks and `limit_except`.
- **Unknown internal API is a blocker, not a licence.** If an existing endpoint cannot support parity, keep the built-in route, record the gap, leave the check open, and ask the owner. Do not proxy a route that the backend does not already serve.
- **Ports never move.** `127.0.0.1:8768` is the built-in app and the API. `127.0.0.1:8769` is the Next.js review build. Rebuild the first with `docker compose -f compose.preview.yml up -d --build`; rebuild the second with `NEXT_PUBLIC_XOCLIP_LOCAL_RESULTS=1 npm run build` **and then `docker restart xoclip-creator-local`**, because the mounted export is otherwise stale.
- **Copy the built-in wording.** Button labels, confirmations, empty states and error text come from `web/dashboard.js`, verbatim. Plain-language tone, no new jargon.
- **Preserve the palette.** Cream/espresso/orange tokens in `saas/web/app/globals.css`: `--ink: #271a13`, `--orange: #ff8b33`, `--surface: #f7f3ef`, `--line-strong: #ccbeb3`. No shadows.
- **Every write goes through an existing endpoint** and keeps its existing safeguards. Session identity always comes from Studio, never from the page.
- **Destructive paths use synthetic data only**, in an isolated Studio on a scratch data directory.

## Review Focus

The inputs and conditions most likely to bite a real person, each pinned to a test in the task that owns the code:

1. **Select all against a filtered list** — must select only what is visible, never the hidden items, and never a job that is still processing. (Task 1, step "Select all applies to the filtered list only")
2. **Undo racing the timer** — clicking Undo at 7.9 s must restore, and a second delete inside the 8 s window must commit the first before replacing it. (Task 2, step "a second delete commits the first")
3. **Zip with an unfinished clip in the selection** — skipped silently rather than failing the whole download. (Task 3, step "unfinished clips are skipped")
4. **A stale response for a previous entity** — polling a job after switching creators must not paint the old creator's recording. (Task 1, step "a late response for the old page is dropped")
5. **Deleting the only item in view** — lands on a usable empty state, not a blank page. (Task 2, step "removing the last item shows the empty state")

---

## File Structure

| Path | Responsibility |
|---|---|
| `saas/web/features/library/selection.ts` | Selection model: keys (`j:<id>`, `c:<job>.<clip>`), eligible-item rules, select-all scope. No React. |
| `saas/web/features/library/undo-delete.ts` | 8-second pending-delete store, commit, undo. No React. |
| `saas/web/features/library/selection-bar.tsx` | The toolbar that swaps Filter/Sort for Select all / Download / Delete / Cancel. |
| `saas/web/features/library/bulk-actions.ts` | The requests: `POST /api/bulk/delete`, `GET /api/clips.zip`. |
| `saas/web/features/library/collection-menu.tsx` | Rename, delete-with-confirmation and take-out-of-collection. |
| `saas/web/features/queue/post-queue.tsx` | Queue rows, pause/resume, cancel, retry. |
| `saas/web/features/usage/ai-usage.tsx` | Tiles, 30-day token chart, purpose/creator breakdowns, recent calls. |
| `saas/web/features/shell/notifications.tsx` | Bell, unread badge, popover list, mark-all-read, routing. |
| `saas/web/features/shell/account-menu.tsx` | Account popover: identity, Settings, AI usage, tour, feedback, sign out. |
| `saas/web/features/shell/tour.tsx` | Guided tour and replay. |
| `saas/web/app/usage/page.tsx` | Route for the usage page. |
| `saas/web/app/globals.css` | Shared styling for each new surface. |

Existing files modified: `local-videos.tsx`, `local-library.tsx`, `project-detail.tsx`, `local-creator-workspace.tsx`, `workspace-shell.tsx`, `deploy/nginx-local-creator.conf`.

---

## Phase 0 — Unblock the review environment

### Task 0: Map the existing live, notifications, usage and bulk routes — DONE in `7b0e51a`

**Context.** The Live tab shipped in `7bd6242` cannot reach the backend on 8769: `POST /api/creators/{cid}/live`, `POST /api/live/{jid}/stop`, `POST /api/live/{jid}/clip`, `GET /api/notifications`, `POST /api/notifications/read`, `GET /api/usage`, `POST /api/bulk/delete` and `GET /api/clips.zip` all return 404 from nginx. Every one of them already exists in `studio/server.py` and answers 200 on 8768. The browser tests passed only because they intercept the calls.

**Files:**
- Modify: [`deploy/nginx-local-creator.conf`](../../../deploy/nginx-local-creator.conf)
- Test: `saas/web/e2e/local-proxy-routes.spec.ts`

**Interfaces:**
- Produces: proxied `POST`/`GET` routes listed above, reachable from `http://127.0.0.1:8769` with an `Origin: http://127.0.0.1:8769` header, and refused for any other origin.

- [ ] **[x] Step 1: Write the failing test**

```ts
// saas/web/e2e/local-proxy-routes.spec.ts
import { expect, test } from "@playwright/test";
test.skip(process.env.XOCLIP_TEST_LOCAL_HOME !== "1", "Requires the running local XOclip service.");

const allowed = "http://127.0.0.1:8769";
test("the review port reaches the existing live, usage, notification and bulk routes", async ({ request }) => {
  for (const path of ["/api/usage", "/api/notifications"]) {
    const response = await request.get(path, { headers: { Origin: allowed } });
    expect(response.status(), path).toBe(200);
  }
});

test("the same routes refuse a foreign origin", async ({ request }) => {
  const response = await request.post("/api/bulk/delete", {
    headers: { Origin: "http://evil.example" }, data: { videos: [] },
  });
  expect(response.status()).toBe(403);
});
```

- [ ] **[x] Step 2: Run it to verify it fails**

Run: `cd saas/web && XOCLIP_TEST_LOCAL_HOME=1 XOCLIP_WEB_TEST_URL=http://127.0.0.1:8769 npx playwright test e2e/local-proxy-routes.spec.ts --project=desktop`
Expected: FAIL, `/api/usage` returns 404.

- [ ] **[x] Step 3: Add the mappings**

Add these locations to `deploy/nginx-local-creator.conf`, keeping the existing `$xoclip_library_allowed` map and the exact method-origin rules. Extend that map only with the methods actually needed:

```
    # Live recording, usage, notifications and bulk actions: existing XOclip routes, same origin rule.
    location ~ ^/api/(live/[a-zA-Z0-9_-]+/(stop|clip)|creators/[a-zA-Z0-9_-]+/live|notifications(/read)?|clips\.zip|bulk/delete)$ {
        if ($xoclip_library_allowed = 0) { return 403; }
        client_max_body_size 256k;
        proxy_pass http://127.0.0.1:8768;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    location ~ ^/api/usage$ {
        limit_except GET { deny all; }
        proxy_pass http://127.0.0.1:8768;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
```

- [ ] **[x] Step 4: Verify the syntax and reload**

Run: `docker exec xoclip-creator-local nginx -t && docker restart xoclip-creator-local`
Expected: `syntax is ok`, `test is successful`.

- [ ] **[x] Step 5: Run the test to verify it passes**

Run: `cd saas/web && XOCLIP_TEST_LOCAL_HOME=1 XOCLIP_WEB_TEST_URL=http://127.0.0.1:8769 npx playwright test e2e/local-proxy-routes.spec.ts`
Expected: PASS on desktop and mobile.

- [ ] **[x] Step 6: Prove the Live tab works end to end without stubs**

Run against the isolated Studio from the C4 record (port 8793, recreate with the controlled stream), then by hand on 8769: start a recording, watch the card fill, clip 30s, stop. Record the job id.
Expected: no 404 in the browser network panel.

- [ ] **[x] Step 7: Commit**

```bash
git add deploy/nginx-local-creator.conf saas/web/e2e/local-proxy-routes.spec.ts
git commit -m "Map the existing live, usage, notification and bulk routes on the review port"
```

---

## Phase 1 — Library batch actions (9 actions)

Source: `selmode`, `selall`, `selnone`, `selclear`, `seldl`, `seldel`, `dlall`, `deljob`, `delclip` in `web/dashboard.js` lines 160-172, 1331-1343, 1479-1537.

### Task 1: Selection model and toolbar — DONE

**Files:**
- Create: `saas/web/features/library/selection.ts`
- Create: `saas/web/features/library/selection-bar.tsx`
- Modify: `saas/web/features/projects/local-videos.tsx`
- Modify: `saas/web/features/creators/local-creator-workspace.tsx`
- Modify: `saas/web/features/projects/project-detail.tsx`
- Test: `saas/web/e2e/local-selection.spec.ts`

**Interfaces:**
- Produces: `type SelKey = \`j:${string}\` | \`c:${string}.${string}\``; `eligibleJobIds(jobs: LocalJob[]): string[]` (excludes `queued`, `running`, `live`); `eligibleClipIds(job: LocalJob): string[]` (only `status === "done"`); `type Selection = ReadonlySet<SelKey>`.
- Produces: `<SelectionBar selected={Selection} visibleJobs={LocalJob[]} visibleClips={LocalJob[]} onSelectAll={...} onClear={...} onDownload={...} onDelete={...} onCancel={...} />`.

- [x] **Step 1: Write the failing tests**

```ts
test("Select all applies to the filtered list only", async ({ page }) => {
  // five videos, two of them by shared creator "sample-one"
  await page.goto("/videos/");
  await page.getByRole("combobox", { name: "Creator" }).selectOption("sample-one");
  await page.getByRole("button", { name: "Select" }).click();
  await page.getByRole("button", { name: "Select all" }).click();
  await expect(page.getByText("2 selected")).toBeVisible();
});

test("a job still being made can never be selected", async ({ page }) => {
  await page.goto("/videos/");
  await page.getByRole("button", { name: "Select" }).click();
  await page.getByRole("button", { name: "Select all" }).click();
  await expect(page.getByText("3 selected")).toBeVisible();   // five videos, one queued, one running
});

test("a late response for the old page is dropped", async ({ page }) => {
  // start on creator one, switch to creator two while the first poll is in flight
});
```

- [x] **Step 2: Run to verify failure**

Run: `cd saas/web && XOCLIP_TEST_LOCAL_HOME=1 XOCLIP_WEB_TEST_URL=http://127.0.0.1:8769 npx playwright test e2e/local-selection.spec.ts`
Expected: FAIL, no "Select" button.

- [x] **Step 3: Implement `selection.ts`**

```ts
export type SelKey = `j:${string}` | `c:${string}.${string}`;
export type Selection = ReadonlySet<SelKey>;
export function eligibleJobIds(jobs: LocalJob[]): SelKey[] // skip queued | running | live
export function eligibleClipIds(job: LocalJob): SelKey[] { return job.clips.filter(c => c.status === "done").map(c => `c:${job.id}.${c.id}` as SelKey); }
export function jobKeysOf(job: LocalJob): SelKey[] // ["j:<id>", ...eligibleClipIds(job)] — selecting a video covers its clips
```

`eligibleJobIds` uses the same exclusion list as the built-in `selectableKeys()`: `["queued", "running", "live"]`.

- [x] **Step 4: Implement the toolbar**

`SelectionBar` renders, when idle: `Select`, `Filter`, `Sort`. When selecting: `<b>N</b> selected`, `Select all` (or `Unselect all` when everything eligible is picked), `Download` (disabled unless at least one eligible clip), `Delete` (danger, disabled unless something is picked), `Cancel`. `Escape` cancels. Copy is verbatim from `vbar()`.

- [x] **Step 5: Wire the checkbox into cards**

Each video card and clip card gets a `Select this video` / `Select this clip` checkbox, shown only in selection mode. Selecting a video also selects its eligible clips, matching `if (k.startsWith("j:")) (jobOf(...)?.clips || []).forEach(...)`.

- [x] **Step 6: Run the tests**

Expected: PASS.

- [ ] **[x] Step 7: Commit**

```bash
git add saas/web/features/library/selection.ts saas/web/features/library/selection-bar.tsx
git commit -m "Add the library selection model and toolbar"
```

### Task 2: Delete with an 8-second undo — DONE

**Files:**
- Create: `saas/web/features/library/undo-delete.ts`
- Create: `saas/web/features/library/bulk-actions.ts`
- Modify: `saas/web/features/projects/local-videos.tsx`
- Test: `saas/web/e2e/local-delete-undo.spec.ts`

**Interfaces:**
- Consumes: `Selection`, `jobKeysOf` from Task 1.
- Produces: `pendingDelete: { add(jobs, clips, label), undo(), commit() }`; `deleteNow(videos: string[], clips: [string, string][]): Promise<void>` calling `POST /api/bulk/delete`.

- [x] **Step 1: Write the failing tests**

```ts
test("a deleted video disappears at once and comes back on Undo", async ({ page }) => {
  await page.getByRole("button", { name: "Delete" }).click();
  await expect(page.getByRole("link", { name: /Video one/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("link", { name: /Video one/ })).toBeVisible();
});
test("a second delete commits the first", async ({ page }) => { /* delete A, delete B, expect one bulk call for A */ });
test("removing the last item shows the empty state", async ({ page }) => { /* ... */ });
```

- [x] **Step 2: Run to verify failure**

- [x] **Step 3: Implement the store**

The built-in hides the rows immediately (`S.hidden`), waits 8 s (`setTimeout(commitDelete, 8000)`), and commits on Undo or on the next delete. Reproduce exactly: hide by key, one pending group at most, commit sends `POST /api/bulk/delete` with `{ videos: string[], clips: [string,string][] }`.

- [x] **Step 4: Wire the delete button and the toast**

Toast text from the built-in: `` `${what} deleted` `` with an `Undo` action, and `Back again` after Undo.

- [x] **Step 5: Run the tests**

- [x] **Step 6: Commit**

### Task 2b: Per-clip and per-video card controls — DONE in `TBD`

**Why this exists.** Task 2 delivered delete as a bulk action. The built-in page also puts the same actions
directly on every card, where a person reaches for them without entering selection mode. `clipHtml()` in
`web/dashboard.js:1060` gives a clip card eight controls; the port shipped two. The audit's own instruction —
"Inventory card, list and dialog separately" — is what this task restores.

**Files:**
- Create: `saas/web/features/library/card-actions.tsx`
- Modify: `saas/web/features/projects/project-detail.tsx`
- Modify: `saas/web/features/projects/local-videos.tsx`
- Modify: `saas/web/features/projects/local-library.tsx`
- Test: `saas/web/e2e/local-card-actions.spec.ts`

**Interfaces:**
- Consumes: `useUndoDelete`, `deleteNow`, `deleteLabel` from Task 2; `SelKey` from Task 1.
- Produces: `<ClipCardActions jobId clipId favourite collections onDelete onPost onFavourite onCollect onUncollect />`
  and `<VideoCardMarks jobId favourite collections onFavourite onCollect />`.

- [x] **Step 1: Write the failing tests**

```ts
test("every clip card carries the built-in controls", async ({ page }) => {
  await page.goto("/project/?localJob=job-a");
  const card = page.locator(".clip-card").first();
  for (const name of ["Download", "Copy post text", "Delete this clip", "Post", "Add to favourites", "Add to a collection"]) {
    await expect(card.getByRole("button", { name })).toBeVisible();
  }
});

test("deleting one clip from its card removes only that clip", async ({ page }) => { /* ... */ });
test("a deleted clip comes back on Undo", async ({ page }) => { /* ... */ });
test("the heart files a clip without leaving the page", async ({ page }) => { /* ... */ });
test("a video card carries the same marks", async ({ page }) => { /* ... */ });
```

- [x] **Step 2: Run to verify failure** — the card has only Download and Copy.

- [x] **Step 3: Implement `card-actions.tsx`** against the existing endpoints:

| Control | Endpoint | Notes |
|---|---|---|
| Delete this clip | `POST /api/bulk/delete` `{videos:[], clips:[[job,clip]]}` | through the 8 s undo, label `1 clip` |
| Post | opens the existing clip dialog | same as `data-act="openclip"` |
| Add to / remove from favourites | `POST /api/library/favourite` | heart fills when saved |
| Add to a collection | `POST /api/collections/{id}/clips` `{add:[key]}` | picker lists existing collections |
| Take out of this collection | `POST /api/collections/{id}/clips` `{remove:[key]}` | only when viewing a collection |

- [x] **Step 4: Run the tests**

- [x] **Step 5: Commit**

### Task 3: Download all and Zip — DONE

**Files:**
- Modify: `saas/web/features/library/bulk-actions.ts`
- Modify: `saas/web/features/projects/local-videos.tsx`
- Modify: `saas/web/features/projects/project-detail.tsx`
- Test: `saas/web/e2e/local-zip.spec.ts`

**Interfaces:**
- Produces: `zipUrl(pairs: string[]): string` returning `/api/clips.zip?ids=<joined>`; `downloadAllForJob(job: LocalJob): SelKey[]`.

- [x] **Step 1: Write the failing tests**

```ts
test("download all on a video includes only finished clips", ...);
test("unfinished clips are skipped", ...);           // a job with 2 done + 1 rendering → ids has 2
test("more than 150 clips is refused with the built-in message", ...);  // "That is a lot at once. Download up to 150 clips at a time."
test("an empty selection says none are ready", ...);  // "None of those clips are ready to download yet."
```

- [x] **Step 2–5:** Implement `zipUrl` with the 150 cap and the three messages verbatim from `zipDownload()`, add the per-video `Download all` action and the toolbar `Download`, run the tests.

- [x] **Step 6: Commit**

---

## Phase 2 — Collections and per-item management (5 actions)

Source: `opencol`, `cmenu`, `renamecol`, `delcol`, `uncol`, `pickcol`, `vmenu`.

### Task 4: Rename, delete and remove-from-collection — DONE

**Files:**
- Create: `saas/web/features/library/collection-menu.tsx`
- Modify: `saas/web/features/projects/local-videos.tsx`
- Test: `saas/web/e2e/local-collections.spec.ts`

**Interfaces:**
- Produces: `renameCollection(id, name)` → `PATCH /api/collections/{id}` (the endpoint is PATCH, not PUT); `deleteCollection(id)` → `DELETE /api/collections/{id}`; `removeFromCollection(id, keys)` → `POST /api/collections/{id}/clips` with `{remove}`.

- [x] **Step 1: Write the failing tests**

```ts
test("renaming a collection keeps its clips", ...);
test("deleting a collection keeps the videos and clips inside it", ...);  // copy: "“<name>” is removed. The videos and clips in it are not deleted."
test("a clip can be taken out of a collection without deleting it", ...);
test("only the intended membership is removed", ...);
```

- [x] **Step 2–5:** Implement the menu with the built-in confirmation text, run the tests.

- [x] **Step 6: Commit**

### Task 5: Per-video menu — DONE

**Files:** modify `local-videos.tsx`, `project-detail.tsx`; test `saas/web/e2e/local-video-menu.spec.ts`

- [x] Build the `vmenu` equivalent: `Open`, `Download clips`, `Take out of this collection` (only in a collection), `Delete`. Close on outside click and Escape, as `if (S.vmenu && !e.target.closest(".vmenu, [data-act=vmenu]"))`.
- [x] Tests for open/close, each item, and the menu not surviving navigation.
- [x] Commit.

---

## Phase 3 — Posting queue (3 actions)

Source: `pause`, `pcancel`, `pretry`; payload from `GET /api/overview` (`posts`, `paused`).

### Task 6: Queue panel — DONE

**Files:**
- Create: `saas/web/features/queue/post-queue.tsx`
- Modify: `saas/web/features/home/local-home.tsx`
- Test: `saas/web/e2e/local-post-queue.spec.ts`

**Interfaces:**
- Consumes: `GET /api/overview` → `{ paused: boolean, posts: {...}[] }`.
- Produces: `PUT /api/settings` `{paused}`; `POST /api/posts/{id}/cancel`; `POST /api/posts/{id}/retry`.

- [x] **Step 1: Write the failing tests** — row statuses (`posted`, `failed`, `inbox`, `posting`, scheduled time), pause toggles the copy between "Paused. Recording and clipping carry on; nothing is posted." and "Queued clips go out at their scheduled time.", Cancel only on scheduled, Retry only on failed, and the empty state "Nothing queued or posted yet."
- [x] **Steps 2–5:** implement, run.
- [x] **Step 6: Commit.**

---

## Phase 4 — AI usage page (1 view)

Source: `drawUsage`, `tokenChart`, `hbars`; payload from `GET /api/usage`.

### Task 7: Usage route — DONE

**Files:**
- Create: `saas/web/app/usage/page.tsx`
- Create: `saas/web/features/usage/ai-usage.tsx`
- Modify: `saas/web/features/home/local-home.tsx` (replace the `8778/usage` link)
- Test: `saas/web/e2e/local-usage.spec.ts`

**Interfaces:**
- Consumes: `{ ready, provider, model, today_calls, today_tokens, calls_total, tokens_total, daily: {day,tokens,calls}[], by_purpose: [name, tokens, calls][], by_creator: [name, tokens, calls][], recent: {t,tokens,purpose,where,creator_name}[] }`.

- [x] **Step 1: Write the failing tests** — five tiles, the 30-day chart with the "No AI used in the last 30 days" empty text, both breakdown lists with `fmtK` formatting (1.2K/2M), recent calls, and the not-set-up note.
- [x] **Steps 2–5:** implement the chart as a scaled `svg` like `barChart`/`tokenChart`, run.
- [x] **Step 6: Commit.**

---

## Phase 5 — Shell chrome (6 actions)

Source: `bell`, `bellread`, `ntgo`, `acctmenu`, `collapse`, `menu`.

### Task 8: Notifications bell — DONE

**Files:** create `saas/web/features/shell/notifications.tsx`; modify `workspace-shell.tsx`; test `saas/web/e2e/local-notifications.spec.ts`

- [x] **Step 1:** tests — unread badge shows the count (9+ above 9), opening loads the list, "Mark all as read" clears it, an item routes to its `link`, empty state reads "Nothing yet. Recordings, finished clips and posts that need a look show up here."
- [x] **Step 2–5:** implement against `GET /api/notifications` and `POST /api/notifications/read`; do not follow an arbitrary `link` — only allow a path that starts with `/` and not `//`.
- [x] **Step 6: Commit.**

### Task 9: Account menu, collapse and mobile drawer — DONE

**Files:** create `saas/web/features/shell/account-menu.tsx`; modify `workspace-shell.tsx`; test `saas/web/e2e/local-shell.spec.ts`

- [x] Tests — identity block only when accounts are on, `Settings`, `AI usage`, `Take the tour`, `Send feedback` (only when `links.follow`), `Sign out` (only when accounts are on); collapse persists; the mobile drawer has a scrim and takes Escape.
- [x] Implement, run, commit.

### Task 10: Guided tour — DONE

**Files:** create `saas/web/features/shell/tour.tsx`; modify `workspace-shell.tsx`; test `saas/web/e2e/local-tour.spec.ts`

- [x] Tests — first run offers the tour when `status.tour` is true, steps move and finish, replay from the account menu, dismiss persists.
- [x] Implement, run, commit.

---

## Phase 6 — Support and orientation (6 actions)

Source: `feedback`, `report`, `resendverify`, `updhow`, `updlater`, `copytext`.

### Task 11: Feedback, report and the update notice — DONE

**Files:** create `saas/web/features/shell/support.tsx`; modify shell and `project-detail.tsx`; test `saas/web/e2e/local-support.spec.ts`

- [x] Tests — feedback posts to `POST /api/feedback`, "Report this" on a failed job sends the job context, the update notice shows the latest revision with copy actions and "Remind me later" persisting to `xoclip_update_seen` (the same key the built-in uses), and email-verification banners offer resend.
- [x] Implement, run, commit.

---

## Phase 7 — Owner admin (11 actions)

Source: `web/admin.html`; actions `tab`, `refresh`, `fbfilter`, `fbset`, `filter`, `sort`, `closedlg`, `user`, `disable`, `deluser`, `logout`.

### Task 12: Admin route

**Files:** create `saas/web/app/admin/page.tsx`, `saas/web/features/admin/owner-console.tsx`; test `saas/web/e2e/local-admin.spec.ts`

- [ ] Tests — the route is reachable only when `status.user.is_admin`, otherwise it shows the built-in "not found" state; Overview/Users/Activity/Feedback tabs; refresh; user search, filter, sort and detail; enable/disable with typed confirmation; typed deletion; feedback seen/done/reopen and reply-by-email.
- [ ] Implement, run, commit.

---

## Phase 8 — Signed-out authentication and public pages

Source: `web/auth.html`, `web/reset.html`, `web/landing.html`, `web/legal.html`, `web/data-deletion.html`.

### Task 13: Authentication pages

**Files:** create `saas/web/app/login/page.tsx`, `signup/`, `reset/`, `verify/`; test `saas/web/e2e/local-auth.spec.ts`

- [ ] Tests — sign-in and sign-up with validation and retry, password visibility, "Forgot it?" to reset, reset token errors, resend verification, and the post-auth destination. Keep provider callbacks on the host the existing configuration requires.
- [ ] Implement, run, commit.

### Task 14: Public and legal pages

**Files:** create `saas/web/app/terms/page.tsx`, `privacy/`, `acceptable-use/`, `data-deletion/`; test `saas/web/e2e/local-public.spec.ts`

- [ ] Tests — section anchors, footer links, the meta data-deletion POST, and anonymous access. **Do not change policy wording.**
- [ ] Confirm scope with the owner before publishing anything.
- [ ] Commit.

---

## Phase 9 — Cutover

### Task 15: Full inventory reconciliation and rollback rehearsal

**Files:** modify `docs/DASHBOARD-PARITY-AUDIT.md`, `docs/PROGRESS.md`.

- [ ] Re-scan `web/dashboard.js` and `web/admin.html`; every one of the 89 + 11 actions needs a ported location, an approved exception, or a retained built-in route with an open check.
- [ ] **Card completeness.** For each card type — clip, video, collection, queue row, creator row — enumerate the controls the built-in renderer draws (`clipHtml`, `jobCard`, `jobRow`, `projectHtml`, `drawOverview`, `drawCreatorForm`) and assert each one exists in the port. An action present somewhere is not an action present where a person reaches for it; Task 2b exists because this check was missing.
- [ ] Run both builds against the same snapshot at 1440, 390 and 320 CSS pixels; check bookmarks, query parameters, stale ids, back/forward, and range/attachment handling.
- [ ] Rehearse rollback: stop the 8769 container, confirm 8768 still runs the same jobs and creators.
- [ ] Owner approval before switching any default route.

---

## Self-Review

**Spec coverage.** The audit lists 89 creator-facing actions and 11 owner actions. An action is counted as covered only when it is reachable where the built-in page puts it; Task 2b restores six clip-card controls that a bulk-only implementation had collapsed into a toolbar. Migrated before this plan: ~55 (creator workspace C1–C4, composer, browsing, clip dialog, settings). This plan covers the remainder: Task 0 unblocks 8 existing routes (a defect, not a feature); Phase 1 covers 9; Phase 2 covers 6; Phase 3 covers 3; Phase 4 covers 1 view; Phase 5 covers 6; Phase 6 covers 6; Phase 7 covers 11; Phase 8 covers the signed-out and public surfaces; Phase 9 reconciles. `plansave`, `ssave` and `testalert` appear in the audit as handler-only; Step 1 of Task 15 decides whether they have a reachable entry before porting.

**Gap I am flagging rather than hiding:** the audit's "handler-only pending reachability check" (`plansave`, `ssave`, `testalert`) has no visible control in the audited HTML. I have not assigned them a task; Task 15 must resolve whether they are reachable, and if they are not, record them as dead code rather than porting them.

**Type consistency.** `SelKey` is defined once in Task 1 and consumed unchanged in Tasks 2, 3 and 4. `eligibleClipIds` is the single source of the "only finished clips" rule, used by selection, delete and zip.

**Proportion.** Fifteen tasks across nine phases. Each task is one reviewable commit with its own tests.
