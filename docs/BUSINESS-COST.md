# XOclip business cost

The financial record for this project. Every figure carries the date, the state of the system when it was taken, and the
commit it was taken at, so a later reader can tell whether a number still applies. Rates and allowances change; the
**source** of each figure is the part that stays useful.

**Read this before assuming anything is free.** The $30 allowance is a trial credit, not a subscription. When it is
spent, the next billed cent is real money.

## Three different budgets, which must not be conflated

| Budget | Value | What it does | Verified? |
| --- | --- | --- | --- |
| **Trial credit** | $30.00 | Prepaid allowance. Spent down as work runs. | Yes, owner-stated |
| **Enforced usage budget** | Not exposed by the CLI | A provider-side cap that stops work when reached. | **No** — last on record as $1, cannot re-verify from here |
| **Out-of-pocket limit** | $0.00 permitted | The owner's willingness to pay beyond credit. | Yes, by intent |

The enforced budget is the one that can stop the pilot mid-run. It is **not** the same number as the credit balance,
and a cap below the remaining credit would halt work while money appears available.

## Current position

Verified 2026-12-05 against the live Modal account.

| Figure | Value | Source |
| --- | ---: | --- |
| Monthly allowance (trial credit) | **$30.00** | Owner, confirmed. Hard ceiling. |
| December metered, to date | **$4.57** | `modal billing summary`, re-checked 2026-12-12 |
| Credits applied | **−$4.51** | `modal billing summary` |
| **Billed to date** | **$0.00** | Covered entirely by trial credit |
| Share of allowance used | **15.2%** | 4.57 ÷ 30 |

Note on reconciling the two commands: `modal billing summary` reports the current period and read **$0.88**, while
`billing report --start 2026-12-01` with **no** end date silently truncated its window and read **$0.6863**. Always pass
an explicit `--end` when quoting a report figure, or the number will be wrong in a way that looks precise.

### Where the money has gone

December, by app, from `modal billing report --start 2026-12-01 --end 2026-12-06`:

| App | Cost | What it is |
| --- | ---: | --- |
| `xoclip-cloud-api` | $0.3630 | US API, the pre-promotion default |
| `xoclip-cloud-api-eu` | $0.2881 | EU API, promoted to default in R2c |
| `xoclip-hosted-staging` | $0.1935 | Earlier staging deployment |
| `xoclip-recorded-worker` | $0.0155 | Render workers |
| Smoke, recovery and rehearsal apps | $0.0161 | One-off verification runs |

**74% of spend so far sits under the two API apps**, against 1.8% for render workers. Read that carefully: the report
attributes cost by app, and **does not separate idle warm-container time from request work**, so this is a share of
spend by app, not a measurement of waste. Only the EU deployment has a warm floor; the US cost is request and cold-start
work on a rollback deployment, not an idle container being paid for.

## The cost model

Modal list rates, as documented in [PROGRESS](PROGRESS.md) and the [Modal region pricing
page](https://modal.com/docs/guide/region-selection#pricing):

| Rate | Value |
| --- | ---: |
| CPU | **$0.0473** per core-hour |
| Memory | **$0.008** per GiB-hour |
| EU multiplier | **1.75×** |

### Fixed cost: the warm API container

Everything below was computed from those rates and the deployed configuration, not estimated by feel.

`saas/workers/modal_api_eu.py:11` keeps one warm container by default (`min_containers=1`), using Modal's minimum
allocation of 0.125 core and 128 MiB.

```
(0.125 × $0.0473 + 0.125 × $0.008) × 1.75  = $0.01210/hour
× 720 hours                                = $8.71 per 30 days
```

**128 MiB is 0.125 GiB, not 0.128 GiB.** An earlier revision of this file used 0.128 and reported $8.74, then
"corrected" the long-standing $8.71 as unexplained. The opposite was true: **$8.71 was right and the revision was
wrong.** The 128 MiB figure is a binary unit, so it divides by 1024.

That is **29% of the entire $30 monthly allowance**, spent whether or not anyone uses the product. It buys the difference
between a cold first request and a warm one. It is the **only** warm floor in the deployment: the US rollback
deployment has no configured `min_containers`.

**Decision to keep visible:** the warm container is worth its 29% only while first-response latency is a product
priority. Setting `XOCLIP_EU_API_MIN_CONTAINERS=0` removes it entirely. That is the single largest cost lever available.

### Variable cost: one rendered job

`saas/workers/modal_app.py:60` requests 2 cores and 4 GiB per render container.

```
(2 × $0.0473 + 4 × $0.008) × 1.75 = $0.22155/hour = $0.0000615/second
```

| Billable worker runtime | Cost |
| --- | ---: |
| 60 s | **$0.0037** |
| 130.7 s | **$0.0080** |
| 318 s | **$0.0196** |

**These are function of worker runtime, not of source duration.** The rows above are labelled by runtime because using
source length as a proxy assumes a 1:1 ratio, which is not established. The measured job set records source seconds
(mean 130.7 s) but no per-job worker runtime, so **the true cost per job is not yet measured** — it is bounded above by
the runtime figures and below by zero. Record worker runtime before quoting a per-job price.

Usage measured 2026-12-05 from `xoclip.jobs`: 24 completed jobs averaging **130.7 s** of source, 10 cancelled at
157.0 s, 1 failed. Cancelled jobs still cost; the container ran until the stop landed.

## What this means at scale

Projection from the measured per-job cost, holding the warm container fixed. **These are projections, not quotes.**

| Scenario | API (fixed) | Render | Total / month | vs $30 |
| --- | ---: | ---: | ---: | ---: |
| 1,000 users × 4 jobs | $8.74 | $78.28 | **$87.02** | 290% |
| 1,000 users × 8 jobs | $8.74 | $156.56 | **$165.30** | 551% |

**The allowance is a pilot budget, not a business budget.** At roughly 4,000 renders a month the bill is near $90, and
render cost is about 90% of it. Video processing — not the dashboard — is what makes this expensive at scale.

The same arithmetic from the capacity side, for cross-reference: at ~318 s per job and 2 worker containers the ceiling is
roughly **22 jobs/hour, about 525/day**. See [CAPACITY](CAPACITY.md).

## Cost per operation, for planning

| Operation | Approximate cost | Notes |
| --- | ---: | --- |
| One 6 s synthetic test job | $0.0004 | R2c verification, metered delta |
| One 45 s minimum job | $0.0028 | |
| One typical job (130.7 s) | $0.0080 | Measured average |
| One month, API warm, no traffic | $8.74 | 29% of allowance |
| One month, API cold (`MIN_CONTAINERS=0`) | **$0.00** | Pays cold-start latency instead |

## Spending rules for this project

1. **Check the allowance before any cloud run.** `modal billing summary`; confirm billed cost is still $0.00 on credit.
2. **Quote a report figure only with an explicit `--end`.** Otherwise the window truncates silently.
3. **Prefer disposable PostgreSQL and local fixtures.** They cost nothing. Use them for anything that can be proven
   locally — this is why the R3a capacity model exists as arithmetic rather than as a load test.
4. **Treat one synthetic job as ~$0.01 if it publishes a clip.** Cheap individually, but a loop of them is not.
5. **Record the metered figure after any run that spends**, with the date and commit, below.
6. **Never enable a schedule** (`XOCLIP_SCHEDULE_RECORDED_RECOVERY`) without checking the allowance first; scheduled
   work spends without anyone watching.

## Ledger

Append one row per cost decision or spending run. This is the audit trail.

| Date | Commit | Event | Metered after | Billed | Note |
| --- | --- | --- | ---: | ---: | --- |
| 2026-12-01 | — | Pricing basis recorded: $0.0473/core-h, $0.008/GiB-h, 1.75× EU | $0.66 | $0.00 | Source of all arithmetic above |
| 2026-12-05 | `5f745fd` | R2c: one 6 s synthetic job through the promoted default | $0.6863 | $0.00 | Added ~$0.004; no clip published (no speech) |
| 2026-12-05 | `7172548` | EU API v7 deployed with the 45 s minimum source length | — | $0.00 | Deploy only, no render |
| 2026-12-05 | `2b5d541` | R5b-1 nginx measurements | — | $0.00 | Local only; no cloud spend |
| 2026-12-05 | `5b01c35` | R3a workload model written | **$0.8762** | **$0.00** | Reconciliation point for this document |
| 2026-12-05 | R3d-1 | Capacity gate: 3 × 120 s at 26 req/s, authenticated | **$0.8762** | **$0.00** | Local load only; warm container already billed, no new spend measurable |
| 2026-12-12 | `7efa702` | Export repair: 6 worker+API deploys (dedupe, caption clock, transcript grant, error detail) | **$4.20** | **$0.00** | Eleven deploys today (six of them this repair). The day measures **$4.20 − $0.91 = $3.29** against the last 2026-12-05 reading, but most of that is the intervening week of sessions, not this one: this session's own deploys are the six EU API + five worker runs. Deploy cost dominates because each `modal deploy` rebuilds and re-warms containers; no renders were billed beyond those already counted |
| 2026-12-12 | `35a6d71` | Export-failure repair: 1 worker + 1 API deploy, plus 3 verification renders (one masked by a grant bug) | **$4.37** | **$0.00** | Two deploys of the frame fix and the failure-reason column. The verification renders cost ~$0.03 of worker time; the older `worker_lost` attempts are counted here too because a failed render bills for its container time |
| 2026-12-12 | `c744bc3` | Hook-in-document: 2 API deploys, 1 worker deploy, 1 backfill run, 1 verification export | **$4.42** | **$0.00** | The export is counted in full: it is the only way to prove the heading reaches the MP4. Backfill and deploys are container-time only. |
| 2026-12-12 | `a88be2d` | No-op save fix: 1 API deploy, 3 verification renders (2 of which were the last renders this bug will ever charge for) | **$4.47** | **$0.00** | The duplicate-render fix was verified by repeating an export three times: 200/200/200, same remake, zero dispatch. Those cost nothing, which is the point. |
| 2026-12-12 | `65f0e16` | Cleanup round 1: index audit, F3 correction, duplicate-revision report. No renders, no deploys - one Modal one-shot (read-only report, container time only) | **$4.57** | **$0.00** | The index work is DDL; the facecam and audit work is frontend. This round cost container-seconds only. |

Two API containers currently run warm — US (`xoclip-cloud-api`) and EU (`xoclip-cloud-api-eu`). US was the pre-promotion
default and is now the rollback target. **It still costs $0.36 of the $0.88 spent.** Setting its minimum to zero is a
cheaper saving than anything else available, and it does not affect the promoted path.

## Open questions, recorded rather than assumed

- **Modal spend limit.** The last confirmed provider cap on record is $1. It has not been re-verified against the $30
  allowance, and the CLI does not expose it. **A cap below the allowance would stop the pilot early**, so this needs
  confirming in the dashboard.
- **Trial credit expiry.** The CLI does not report an expiry date. If credits expire, metered cost becomes billed cost
  without warning.
- **Network egress.** $0.02 so far, with a matching allowance. R2 transfers bypass the API, so this stays small until
  clips are downloaded at volume.
- **GPU.** Not used. `saas/workers/modal_app.py` runs CPU only. Any GPU work would be a step change in cost, not a
  line item.

