# Follow-ups found while measuring

Findings that surfaced during the responsiveness work and are **not** in the rollout checklist. Each has a reproduction
and a reason to care, so it can be picked up without re-deriving it. Nothing here blocks the rollout; they are ordered by
what will hurt first.

Status key: **open** · **blocked** · **done**

---

## F1. `auth_http` is by design, cached, and owner-scoped — **closed, no change**

**Found:** R4a route baseline. **Investigated:** 2026-12-05. **Outcome: working as intended.**

`Server-Timing` showed `auth_http` of 174 ms on Usage and 149 ms on Ops. I recorded that as a cost on a page creators use.
Measurement contradicts part of that, so the finding is corrected rather than fixed.

**There is already a cache.** `CreatorSessions` verifies the JWT locally against JWKS and keeps a **60 s profile cache**
(`PROFILE_TTL`, `saas/api/auth.py:25`). `_authenticate` returns from it unless a route asks for `fresh=True`. A burst of
six warm `/v1/me/processing-usage` requests paid **`auth_http` zero times**:

| Request | `api` | `auth_http` |
| --- | ---: | ---: |
| usage, first after expiry | 796 ms | 348 ms |
| usage ×6 warm | 60–64 ms | **absent** |
| bootstrap | 144 ms | absent |
| creators | 85 ms | absent |

So the 174/149 ms figures in the baseline were the **first call after the 60 s window**, not a per-request cost. My
claim that a creator "pays a live Supabase round-trip on every request" was wrong.

**Two routes do pay it every time, deliberately.** `/v1/ops/admission` and `/v1/ops/queue` depend on `fresh_user`, which
sets `fresh=True` and skips the cache by design, because operator powers should stop the moment a session is revoked.
Measured 48–118 ms of `auth_http` per call:

| Call | `api` | `auth_http` |
| --- | ---: | ---: |
| ops/admission, 1st | 180 ms | 118 ms |
| ops/admission, 2nd | 145 ms | 86 ms |
| ops/queue, 1st | 143 ms | 58 ms |
| ops/queue, 2nd | 124 ms | 48 ms |

That is the right trade: an operator hitting a revocation-sensitive control should not act on a cached identity.

**`has_job_quota_exemption` also forces a live check, but only for one configured account.** It returns `False`
immediately for anyone else (`saas/api/auth.py:247`), so it is not a cost most users pay. It runs on
`POST /v1/workspaces/personal`, which existing accounts do not call.

**Why no change:** the cache already covers ordinary traffic, the uncached paths are privilege-sensitive by intent, and
removing the fresh check would let a revoked operator session act for up to 60 s. The remaining cost is on an
operator-only screen, which the rollout already keeps out of ordinary navigation.

**What was learned:** `Server-Timing` reports per-request phases, and reading one sample as a steady-state cost is the
same first-call mistake this project has now made four times — TLS columns, R5b's cold-pool reuse, the route baseline,
and this. When a phase is large, sample it twice before calling it a cost.

## F2. No index matches the general workspace job list — **benchmarked, worth adding at scale, not yet**

**Found:** plan inspection. **Benchmarked:** 2026-12-05 on disposable PostgreSQL 17 with synthetic history.

The dashboard lists jobs ordered by `(created_at DESC, id DESC)` scoped to a workspace with `deleted_at IS NULL`
([`saas/data/dashboard.py:19`](../saas/data/dashboard.py)). No index matches that shape. `jobs_by_creator` has
`creator_id` between workspace and date and is partial on `creator_id IS NOT NULL`, so it cannot serve the general list
— and its `idx_scan` is 0.

**Benchmark.** 200 workspaces, 200,000 jobs, one workspace holding ~900 live rows, the limit-31 read the dashboard runs:

| | Plan | Time |
| --- | --- | ---: |
| Before | Seq Scan + top-N heapsort | **10.335 ms** |
| After `(workspace_id, created_at DESC, id DESC) WHERE deleted_at IS NULL` | **Index Only Scan**, sort eliminated | **0.099 ms** |

**104× faster**, and the sort disappears rather than being made cheaper. Index costs **10 MB against an 18 MB table**. Write
overhead measured as noise: 2,000 inserts took 14.9 ms with the index and 15.3 ms without, so there is no measurable
insert penalty at that ratio.

**Production does not need it yet.** The largest real workspace holds **15 live jobs** across 13 workspaces, and the
current plan is a 1.9 ms seq scan over 35 rows. The planner is right to ignore an index at that size.

**Decision:** do not migrate now. Add it when either condition holds — a workspace passes roughly 5,000 live jobs, or
the bootstrap read exceeds about 5 ms of `sql;dur` on a representative account. The DDL is one statement:
`CREATE INDEX CONCURRENTLY jobs_list_idx ON xoclip.jobs (workspace_id, created_at DESC, id DESC) WHERE deleted_at IS NULL;`
Verify with `EXPLAIN (ANALYZE, BUFFERS)` afterwards that the plan switches to an index scan, since a small workspace will
still seq-scan by design.

## F3. An index is redundant and misnamed — **open, low risk**

**Found:** catalogue inspection during the audit.

```
upload_sessions_pkey                 USING btree (id)
upload_sessions_workspace_id_unique  USING btree (workspace_id, id)
```

`(workspace_id, id)` is redundant with the primary key on `id`, because `id` is already unique — the extra column adds
nothing to uniqueness. The **name** is the larger problem: it reads as "one upload session per workspace", which is not
what it enforces, and a future reader could rely on that.

**Why it matters:** a misnamed constraint invites a wrong assumption, and a redundant index costs a write on every
insert.

**First step:** confirm nothing references the constraint by name, then either drop it or rename it to what it does.
Coordinate with the migration that created it.

---

## F4. Nine indexes have never been scanned — **open, investigate**

**Found:** `pg_stat_user_indexes` on the live database: **49 indexes in `xoclip`, 9 with `idx_scan = 0`**.

Never-scanned is not proof of uselessness — statistics reset on restart, and an index may exist for a query that has
not run yet. It is a list worth checking rather than a defect.

**First step:** list them, then check each against the queries in `saas/data/`. A usage-fallback index is likely
legitimate; one that no query shape can use is dead weight on every write.

---

## F5. Live journeys — **done, both verified**

**B. A valid spoken 45+ second upload through publication and playback — done, 2026-12-05.** Earlier notes said the
recorded smoke published zero clips and I recorded "no direct evidence". That was wrong: I generalised from one smoke
test instead of querying the data. Three real jobs over the 45 s minimum have published stored, captioned clips:

| Job | Source | Clips | With captions | Stored in R2 |
| --- | ---: | ---: | ---: | --- |
| `9a0ac023-6c27-4452-9b48-1135b7e22bc3` | **1,225 s** (20 min) | 5 | 3 | yes, 11.6 MB files |
| `50478df3-c1b4-434f-ae07-1c4d30bc9859` | 129 s | 3 | 3 | yes |
| `a11e7350-3f5b-4215-8b8a-4ba83656d84f` | 61 s | 2 | 2 | yes |

Clip titles come from real speech (`"Shrimp Uses Bubble to Stun Fish"`), the object keys resolve to workspace-scoped R2
paths, and durations match the requested spans. This is the full journey: real video in, captioned clips out.

**A. A second invited account — done, verified both in data and through the guard.** Two accounts hold jobs in
separate workspaces:

| Account | Workspace | Jobs |
| --- | --- | ---: |
| account A (owner) | `f26b3d86-…` | 16 |
| account B (invited) | `9c2815f6-…` | 1 |

The data separation is not the interesting part — the guard was tested directly against the live EU default, signed in
as one account while requesting the other's resources:

| Request | Result |
| --- | --- |
| Own workspace creators / library / jobs | **200**, real rows |
| Foreign workspace creators / library / jobs | **404** `Workspace not found.` |
| Own job detail | **200** |
| Foreign job, foreign workspace | **404** `Job not found.` |
| **Foreign job id inside MY workspace** | **404** `Job not found.` |

The last row is the one that matters: a caller cannot reach a foreign object by pairing its id with a workspace they do
own. The 404 rather than 403 is deliberate and correct — a distinct "forbidden" would confirm the object exists, so
foreign and missing are intentionally indistinguishable.

**This was already covered.** [`tests/test_hosted_identity.py:161`](../tests/test_hosted_identity.py) asserts exactly
that property — `foreign.status_code == missing.status_code == 404 and foreign.json() == missing.json()` — across 80
assertions covering concurrent workspace creation, membership roles and profile identity. The live probe above confirms
the deployed path behaves the same way; no new test was needed and none was added.

## F6. Prefetch has no measured hit rate — **open**

R4c added speculative warming and R4c-2 bounded it. Click latency is measured (**11–27 ms**), and request cost is
measured (**4.90 vs 2.95 calls per navigation**), but the question the policy turns on is unanswered: **how many of the
warmed projects does a person actually open?**

If the hit rate is high, the cost is well spent. If it is near zero, the same latency is available for less by warming
only on intent.

**First step:** instrument which warmed project ids lead to a click. This belongs with the 100-session gate rather than
on its own, since it needs real traffic to mean anything.

---

## F7. `max_fails=0` assumes one region — **confirmed as intended for now**

The EU upstream has `max_fails=0`, which stops nginx removing a healthy single upstream after one transient connect
failure. That is correct while there is **one** regional API and wrong the moment a peer exists: a dead backend would
never be removed and would keep taking traffic.

Owner decision, 2026-12-05: **one warm API in `eu-west`**, US kept only as a cold manual fallback. So the setting is
intended, not accidental. Revisit when a second active region or a real failover peer is added, at which point it
becomes `max_fails=2` or `3` with genuine failover and an isolated unreachable-peer test.

Related: the US endpoint reads the same EU database, so it is not a database failover path either. See the rollback note
in [HOSTED-STAGING](HOSTED-STAGING.md#rollback-must-be-an-eu-revision-not-a-region-switch).

Set during R3d-1 to stop nginx removing a healthy single upstream after one transient connect failure. Correct while
there is one regional API and **wrong the moment a peer exists**: a genuinely dead backend would never be removed and
would keep taking traffic.

**First step:** when a second region is added, change to `max_fails=2` or `3` with real failover, and test an
unreachable peer plus its recovery in isolation. Recorded here so it is not discovered during an incident.

---

## Order I would take them

F1 was investigated and closed without a change; it is kept below as the corrected record.

1. **F6** — decides whether the prefetch policy is right; needs the 100-session gate.
2. **F2** — benchmarked, decision recorded; add at scale.
3. **F4**, **F3** — tidy-ups, no user impact.
4. **F7** — only when a second region exists.

## Not follow-ups

These were investigated and closed, recorded so they are not reopened:

- **Speculative prefetch cost** — measured, policies named, decision recorded in R3d-1.
- **Connection reuse** — the proxy does reuse warm connections; worker count is the variable. Measured in R5b-1.
- **"Project page cancels a live job"** — false. The owner cancelled it manually. Retracted in `2e187a0`.
- **"8 API slots vs 4 DB connections is a design defect"** — wrong; the pooler is in transaction mode.
