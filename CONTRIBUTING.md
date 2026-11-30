# Contributing to XOclip

Start with the [PRD](docs/PRD.md) and [build progress](docs/PROGRESS.md). Use the [execution guide](docs/EXECUTION.md)
for the next task and its verification steps. Keep each change small enough to review and run independently.

- Put shared media and clipping logic in `studio/` and the current local dashboard in `web/`. Introduce hosted API, worker, and web entry points under `saas/` as each becomes runnable.
- Use a test, a reproducible clip sample, or a measured before-and-after result to verify a change. Keep code moves and changes in behavior reviewable on their own.
- Describe the creator impact, verification, and rollout or migration implications in the pull request.
- Replace outdated requirements in the PRD and record the decision and reason in the progress log.

Run the local regression suite with `python tests/run.py`. It starts a temporary app with an empty data directory. GitHub Actions runs the same suite for pushes and pull requests. See the [README](README.md) for local setup and [deployment guide](DEPLOY.md) for Docker.
