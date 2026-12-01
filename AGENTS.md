# Working on XOclip

Use **XOclip** for the product name in UI, docs, and prompts. Use `xoclip` for machine names and `XOCLIP_*` for environment variables.

A short map for contributors and AI coding assistants.

## Product and repository decisions

Use [docs/PRD.md](docs/PRD.md) for product requirements and component boundaries. Track the current phase and
upcoming work in [docs/PROGRESS.md](docs/PROGRESS.md). Use [docs/EXECUTION.md](docs/EXECUTION.md) for task steps,
verification, debugging, and handoffs between coding agents. When a decision changes, check the effect on
creators, code, data, and cost. Update the PRD and record the dated reason in the progress log.

Keep hosted application code separate from the shared Python engine. Make code moves in small, testable changes
and describe any effect on deployment, upgrades, or rollback.

Migrate creator and admin workflows into the Next.js, TypeScript, Tailwind, and shadcn/ui app in `saas/web/`
in reviewable slices. Each slice should map the legacy workflow, verify the new flow, and pause for the owner's
review before starting the next slice. Retire a legacy screen only after its replacement passes the relevant
checks and the owner approves the cutover.

Use the [feature parity checklist](docs/CREATOR-DASHBOARD.md#feature-parity-before-cutover) for every dashboard cutover. Preserve existing behavior and saved data across upgrades. Record owner-approved behavior changes explicitly.

Follow the [dashboard migration handoff](docs/DASHBOARD-MIGRATION-HANDOFF.md) for all frontend parity slices. For these slices, edit application code only in `saas/web/`. Treat the original UI, backend, service configuration, schemas, workers and engine as read-only. The sole proxy exception is a narrowly scoped mapping for an existing endpoint that preserves current safeguards. If parity requires backend work, keep the working built-in route, record the gap and leave its check open.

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

## Installing or updating XOclip for someone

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

- Run: `python -m studio.server` (settings from `.env`; see `.env.example`). Needs Python 3.10+ and `ffmpeg`.
- The speech model (about 480 MB) downloads by itself on first start; `python -m studio.fetch_model` gets it ahead of time.
- Tests: `python tests/run.py`. It starts a throwaway copy on a spare port with an empty data folder. Run it
  before and after any change to `studio/`. No keys needed.
- To try a risky change by hand without touching real data:
  `XOCLIP_DATA=<temp folder> XOCLIP_PORT=8766 python -m studio.server`.

## Where things are

| File | What it does |
|---|---|
| `studio/server.py` | Every web route, and the gate that runs before each request (who is asking, limits, headers) |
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
| `web/index.html` | The signed-in dashboard shell |
| `web/dashboard.css`, `web/dashboard.js` | Dashboard styles and behavior, with no build step |

## Rules worth knowing

- **Sign-in is off by default** (`config.ACCOUNTS`): every request then belongs to one built-in owner
  (`auth.local_user()`). With `XOCLIP_ACCOUNTS=1` it is a normal multi-user site. Both paths are tested.
- **Who is asking** always comes from the session (`ctx.uid()`), never from the request body. Background threads
  set it themselves with `ctx.as_user(...)`.
- **Anything that changes what a user sees must call `ctx.bump()`**. The page polls `/api/sync`, which answers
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
