# A one-shot data repair, runnable where the database credential lives.

The Modal images ship `saas` and not `scripts`, so a repair that only existed in `scripts/` could not reach the database
from the environment that actually holds the connection string. These entry points wrap `saas/maintenance/`.

## When to use

- `saas/maintenance/hook_backfill.py` — seeds each clip's stored edit document with the heading that previously lived only
  on `clip_artifacts.hook`. Run once after deploying the change that added `document.hook`.

## How to run

Dry run first, always:

```bash
modal run -m saas.workers.modal_app::backfill_hook --dry-run
```

Then for real:

```bash
modal run -m saas.workers.modal_app::backfill_hook
```

Both print counts. `already` means the document had it; `appended` means a revision was added; `refused` means the
document would not validate and was left alone; `changed_underneath` means someone saved while the repair was running and
that clip was skipped rather than raced.

The local CLI (`python -m scripts.backfill_hook_document`) calls the same function, for a machine that has
`XOCLIP_HOSTED_DATABASE_URL` set.
