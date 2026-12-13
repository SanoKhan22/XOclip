# Working on XOclip

Use **XOclip** for the product name in UI, docs, and prompts. Use `xoclip` for machine names and `XOCLIP_*` for environment variables.

A short map for contributors and AI coding assistants.

## Response language

Write every reply, plan, summary, and commit message in **English**. Use English even when
earlier turns in the same session, a compaction summary, or a tool or image-reading result
is in another language. If a reply starts in another language, stop and rewrite it in
English before sending.

## Product and repository decisions

Use [docs/PRD.md](docs/PRD.md) for product requirements and component boundaries. Track the current phase and
upcoming work in [docs/PROGRESS.md](docs/PROGRESS.md). Use [docs/EXECUTION.md](docs/EXECUTION.md) for task steps,
verification, debugging, and handoffs between coding agents. When a decision changes, check the effect on
creators, code, data, and cost. Update the PRD and record the dated reason in the progress log.

Start with the earliest open release in the [delivery checklist](docs/ROADMAP.md)
and check [Up next](docs/PROGRESS.md#up-next) for the latest handoff. Use the [capacity runbook](docs/CAPACITY.md)
for offline load tests and budgeted cloud verification. Prefer local fixtures and disposable PostgreSQL for
routine tests. Verify the workspace budget before enabling scheduled recovery or running cloud load tests.

**Money.** [Business cost](docs/BUSINESS-COST.md) is the financial record and the tool for any cost question: the
allowance, the verified per-hour and per-job rates, what a month costs at a given scale, and a dated ledger of
spending runs with the commit each happened at. The allowance is a **$30 trial credit, not a subscription** — when it is
spent, the next cent is real money. Read that file before promising a free run, changing a container minimum, enabling a
schedule, or answering "can we afford this". Append a ledger row after anything that spends, naming the commit and the
metered figure, so a later reader knows which state of the system a number describes. Quote a
`modal billing report` figure only with an explicit `--end`, or the window truncates silently and looks precise.

Keep hosted application code separate from the shared Python engine. Make code moves in small, testable changes
and describe any effect on deployment, upgrades, or rollback.

**XOclip is one cloud SaaS.** `saas/web/` is the only frontend. Serve the dashboard at
`http://127.0.0.1:8769/` for current reviews. The Modal deployment serves FastAPI and workers only.
Keep browser API requests relative to the dashboard origin, with the upstream configured in the proxy.
Deploy this same Next.js app when `xoclip.com` is ready. Keep the Google return route inside the dashboard.

The hosted pilot uses Supabase Auth for Google sign-in. Verified email sign-in and recovery are planned.
The browser sends its access token to `saas/api/`. FastAPI checks workspace membership and entitlement,
persists records in Supabase Postgres,
dispatches processing to Modal, and issues scoped URLs for direct transfers to private Cloudflare R2.
New dashboard workflows must use this contract. Remove the Studio proxy, local-mode switches, and links to
port 8768 as their cloud replacements pass verification. Treat the old Studio app and `web/` as temporary
migration sources and behavior references. Keep the shared Python engine for cloud workers.

For each integration, begin with the existing React screen and trace its controls to their data and actions.
If an endpoint or response field is missing, record it in the execution guide and implement the hosted contract
for that slice. Preserve the designed controls and their pending state until verified. The historical staging
upload form was a backend test. The current `/staging/` route handles sign-in and callback navigation.

Use the [frontend dependency audit](docs/CLOUD-FRONTEND-AUDIT.md) for what the cloud screens call today, the
[frontend and backend gap review](docs/FRONTEND-BACKEND-GAP.md) for which capabilities have no hosted endpoint
yet, and the [feature parity checklist](docs/CREATOR-DASHBOARD.md#feature-parity-before-cutover) for how to
verify a screen before replacing it.

`docs/DASHBOARD-MIGRATION-HANDOFF.md`, `docs/DASHBOARD-PARITY-AUDIT.md` and
`docs/CREATOR-WORKSPACE-MIGRATION.md` describe the closed Studio parity target. Read them as behaviour
references only; they are marked superseded at the top and must not be followed as architecture.
Make small UI and backend changes together where needed. Verify the cloud workflow and preserve existing
behavior where supported. Record scope changes and pause for the owner's review at each slice.
Build a one-time import for the selected local creators, settings and test media. Keep the source intact,
verify the destination workspace and results, and retire port 8768 only after owner-approved cutover.

## Marking work done

- Commit each verified, coherent change on the working branch before handing it over for review. Give each
  commit a descriptive subject and a body explaining what changed, why, the checks run and their results,
  and any outstanding work. When a calculation changes, include the formula or threshold, units, and a
  representative result. Identify estimates and distinguish earlier staging evidence from tests run now.
  Record useful log references in the progress log and keep secrets and raw private logs out of Git.

- Use Markdown checkboxes for implementation tasks and their verification steps in [docs/EXECUTION.md](docs/EXECUTION.md).
- Mark a check `[x]` only after running the relevant command or manual check and confirming the expected result.
- Mark the parent task complete in [docs/PROGRESS.md](docs/PROGRESS.md) only after its required checks pass. Record the
  commands, results, and environment so the next agent can verify the handoff.
- Leave failing, skipped, or blocked checks unchecked. Record the reason and the next concrete action. Apply these
  rules in every coding agent, including after switching tools or sessions.
- For hosted workflows, test and log each meaningful state transition with the job and attempt IDs. When
  debugging, reproduce the failure, use the logs to find the first failing stage, and record the check and result
  in the execution guide or progress log. Keep credentials, signed URLs, and private media content out of logs.

## Legacy Studio installation and data recovery

**Before installing, ask the person where to put it**, and suggest a short, permanent folder: `C:\xoclip` on
Windows, `~/xoclip` on a Mac or Linux. Do not just clone into the folder you happen to be running in: AI assistants
often run in a temporary, scratch or session workspace, which gets deleted, and whose path is long enough that
Windows cannot load the speech library (Windows can't open files whose full path is over 260 characters; the error
is "DLL load failed ... The filename or extension is too long"). Tell the person where you put it.

**When updating**, look at where XOclip is first. If its folder path is long (roughly over 100 characters) or inside
a temporary or assistant workspace, ask the person whether to move it to `C:\xoclip` (or `~/xoclip`) as part of the
update. Moving is safe when done like this: clone the latest version into the new folder, copy over `.env`,
`storage.json` and the `data` folder if there is one (the videos and clips; `storage.json` may point to a data folder
elsewhere, which then stays where it is), install the requirements, start it from the new folder, check the clips
are there, and only then offer to delete the old folder. Never delete anything without asking.

## Run and test

- For the SaaS, use the [cloud verification and cutover checks](docs/EXECUTION.md#cloud-dashboard-cutover).
- For isolated legacy or shared-engine regression checks, run: `python -m studio.server` (settings from `.env`; see `.env.example`). Needs Python 3.10+ and `ffmpeg`.
- The speech model (about 480 MB) downloads by itself on first start; `python -m studio.fetch_model` gets it ahead of time.
- Tests: `python tests/run.py`. It starts a throwaway copy on a spare port with an empty data folder. Run it
  before and after any change to `studio/`. No keys needed.
- To try a risky change by hand without touching real data:
  `XOCLIP_DATA=<temp folder> XOCLIP_PORT=8766 python -m studio.server`.

## Where things are

| File | What it does |
|---|---|
| `studio/server.py` | Retiring local testbed routes and legacy request checks |
| `studio/config.py` | Every setting, read from environment variables |
| `studio/ai.py` | The only code that talks to an AI service, and the AI settings saved from the dashboard (`ai.json` in the data folder) |
| `studio/brain.py` | The prompts: finding clips, live judging, hooks and titles, caption fixes |
| `studio/usage.py` | The record of AI calls and tokens shown on the AI usage page |
| `studio/jobs.py` | Local job storage, scheduling, and notifications |
| `studio/recorded.py` | The recorded-video engine and shared clip rendering |
| `studio/job_queue.py` | The local fair queue and admission policy |
| `studio/live.py` | Live recording and clipping |
| `studio/transcribe.py`, `studio/asr_worker.py` | Speech to text, here or on a second machine |
| `studio/render.py` | Cutting, layouts and captions (ffmpeg and Pillow) |
| `studio/media.py` | Downloading (yt-dlp), probing, audio |
| `studio/auth.py`, `studio/account.py`, `studio/admin.py` | Sign-in, deleting things, the admin dashboard |
| `studio/db.py` | Database tables (SQLAlchemy core; SQLite or PostgreSQL) |
| `saas/api/` | Hosted FastAPI entry point and Supabase user verification |
| `saas/data/` | Hosted PostgreSQL migrations and workspace membership |
| `saas/web/` | Shared hosted Next.js dashboard for creators and operators |
| `docs/BUSINESS-COST.md` | Allowance, verified rates, cost at scale, and the dated spending ledger |
| `docs/CAPACITY.md` | Workload in requests per second, and the offline capacity harness |
| `docs/FOLLOW-UPS.md` | Findings outside the rollout checklist, with reproductions and an order |
| `web/index.html` | Legacy dashboard behavior reference |
| `web/dashboard.css`, `web/dashboard.js` | Dashboard styles and behavior, with no build step |

## Rules worth knowing

- **Cloud identity** comes from the verified Supabase session. FastAPI checks workspace membership for every
  workspace-scoped operation. User-supplied IDs do not establish identity or grant access.

- **Legacy Studio sign-in is off by default** (`config.ACCOUNTS`): every request then belongs to one built-in owner
  (`auth.local_user()`). With `XOCLIP_ACCOUNTS=1` it is a normal multi-user site. Both paths are tested.
- **In Studio, who is asking** always comes from the session (`ctx.uid()`), never from the request body. Background threads
  set it themselves with `ctx.as_user(...)`.
- **Legacy Studio changes visible to a user must call `ctx.bump()`**. The page polls `/api/sync`, which answers
  from memory when that user's counter has not moved.
- **Text from videos is untrusted**: it goes into prompts through `brain._safe` and out through `brain._text`.
- **Adding an AI provider**: add a row to `PROVIDERS` in `studio/ai.py`. If it speaks the OpenAI chat format that
  is all; otherwise add one function that returns `(parsed JSON, tokens in, tokens out)`.
- **Clips are rendered in a short temporary folder** and moved into place (`render.render_clip`): ffmpeg's caption
  step cannot open paths longer than 260 characters on Windows.
- **Secrets** are read from the environment or from files named by `*_FILE` settings. Never write a key, a real
  address or a personal path into a tracked file.
- **Local legacy pages** in `web/` use HTML, CSS, and JavaScript. Keep the existing palette, no shadows, and
  hover states that change colour only when maintaining those pages. New dashboard work belongs in `saas/web/`.
- Comments and messages are written in plain language for people who do not program. Keep that tone.

## Carried-over session memory

Read `docs/agent-context/PROJECT-CONTEXT.md` before planning. It holds the part `PRD.md`, `PROGRESS.md`, `ROADMAP.md`
and `EXECUTION.md` do not: what the earlier Codex sessions said, the decisions made in passing, the errors already hit,
and where each session stopped. It never overrides those docs — they stay authoritative.

- `docs/agent-context/PROJECT-CONTEXT.md` — distilled memory. Read first. Hand-maintained, under ~120 lines.
- `docs/agent-context/INDEX.md` — mechanical index of all 10 Codex sessions. Regenerate; never hand-edit.
- `docs/agent-context/sessions/<date>-<id>.md` — one digest per session; `sessions/transcripts/` — full transcripts.
  Grep the transcripts for exact commands, diffs and error text instead of reading them whole.
- Sessions from `~/Desktop/XOclip` (`saas` branch) are **product history, not this tree's state** — verify any path they
  mention before acting on it.

Regenerate the mechanical layer with
`node ~/.dsh/codex-memory.mjs --all --repo ~/.codex/worktrees/xoclip-foundation/XOclip` — it rewrites `INDEX.md` and
`sessions/`, never `PROJECT-CONTEXT.md`. Update `PROJECT-CONTEXT.md` only when the carried-over history it describes
becomes inaccurate; decisions still go to the dated Decision Log in `docs/PROGRESS.md`.
