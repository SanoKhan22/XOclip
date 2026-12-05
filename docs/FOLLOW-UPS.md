# Follow-ups found while measuring

Findings that surfaced during the responsiveness work and are **not** in the rollout checklist. Each has a reproduction
and a reason to care, so it can be picked up without re-deriving it. Nothing here blocks the rollout; they are ordered by
what will hurt first.

Status key: **open** · **blocked** · **done**

---

## F1. `auth_http` adds 149–174 ms to the two operator-adjacent routes — **open**

**Found:** R4a route baseline, [`route-baseline.json`](baselines/route-baseline.json).

Every response carries `Server-Timing` phases. Ordinary reads spend about **1 ms in `jwt`** and **20 ms in `sql`**, but
`/v1/me/processing-usage` and `/v1/ops/admission` each pay a separate **`auth_http` of 174 ms and 149 ms** on every
request:

```
usage         api=234ms jwt=1ms auth_http=174ms sql=19ms
staging-ops   api=212ms jwt=1ms auth_http=149ms sql=21ms
```

That is a live Supabase round-trip to `/auth/v1/user` ([`saas/api/auth.py:179`](../saas/api/auth.py)), which the other
reads do not make. It roughly triples those two routes' server time.

**Why it matters:** Usage is a page a paying creator will open. 174 ms of a 234 ms response is a network hop to verify a
session the local JWKS check already verified.

**First step:** confirm whether the call is needed on a path where the token is already verified, or whether its result
is cacheable per session. Do not remove it before checking what fails without it — it is the fallback that catches a
revoked session. Measure before and after with `Server-Timing auth_http`.

---

## F2. No index matches the general workspace job list — **open**

**Found:** query-plan inspection during the audit; confirmed against the live catalogue.

The dashboard's list query orders by `(created_at DESC, id DESC)` scoped by `workspace_id` with `deleted_at IS NULL`
([`saas/data/dashboard.py:19`](../saas/data/dashboard.py)). There is **no index for that shape**.

- `jobs_by_creator` has `creator_id` between workspace and date, and is partial on `creator_id IS NOT NULL`, so it
  cannot serve the general list.
- `jobs_source_usage_by_account` is a different shape.

At 35 rows the planner does a memory quicksort and it is invisible. It becomes a real sort at scale.

**Why it matters:** this is the first query every signed-in session runs.

**First step:** benchmark a partial index on `(workspace_id, created_at DESC, id DESC) WHERE deleted_at IS NULL` against
representative history before adding it. A small plan gives no reason to migrate today, so the benchmark decides — not
the plan.

---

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

## F5. No direct evidence for two live journeys — **open, needs the owner**

Both are marked done in the rollout on the strength of narrower checks. Neither has direct evidence.

**A. A regular invited account walkthrough.** Hosted flows have been exercised as the owner's own account. A second
invited account has not signed in, been shown its own workspace, and confirmed it cannot see the owner's data.

**B. A valid spoken 45+ second upload through publication and playback.** The recorded short smoke proved dispatch and
cost accounting but published **zero clips** — the fixture had no speech. Nothing yet shows a real talking video
becoming captioned clips that play.

**Why it matters:** every other hosted box rests on these two working. They are also the cheapest possible checks.

**First step:** for A, invite a second account and confirm isolation. For B, upload a real spoken short and follow it to
playback. Both need a real video file and a small spend; check [BUSINESS-COST](BUSINESS-COST.md) first.

---

## F6. Prefetch has no measured hit rate — **open**

R4c added speculative warming and R4c-2 bounded it. Click latency is measured (**11–27 ms**), and request cost is
measured (**4.90 vs 2.95 calls per navigation**), but the question the policy turns on is unanswered: **how many of the
warmed projects does a person actually open?**

If the hit rate is high, the cost is well spent. If it is near zero, the same latency is available for less by warming
only on intent.

**First step:** instrument which warmed project ids lead to a click. This belongs with the 100-session gate rather than
on its own, since it needs real traffic to mean anything.

---

## F7. `max_fails=0` becomes wrong with a second region — **open, blocked on multi-region**

Set during R3d-1 to stop nginx removing a healthy single upstream after one transient connect failure. Correct while
there is one regional API and **wrong the moment a peer exists**: a genuinely dead backend would never be removed and
would keep taking traffic.

**First step:** when a second region is added, change to `max_fails=2` or `3` with real failover, and test an
unreachable peer plus its recovery in isolation. Recorded here so it is not discovered during an incident.

---

## Order I would take them

1. **F5** — two live journeys with no evidence, cheapest to close, and everything else assumes them.
2. **F1** — the largest avoidable cost on a page creators use.
3. **F6** — decides whether the prefetch policy is right; needs the 100-session gate.
4. **F2** — benchmark before migrating; harmless until scale.
5. **F4**, **F3** — tidy-ups, no user impact.
6. **F7** — only when a second region exists.

## Not follow-ups

These were investigated and closed, recorded so they are not reopened:

- **Speculative prefetch cost** — measured, policies named, decision recorded in R3d-1.
- **Connection reuse** — the proxy does reuse warm connections; worker count is the variable. Measured in R5b-1.
- **"Project page cancels a live job"** — false. The owner cancelled it manually. Retracted in `2e187a0`.
- **"8 API slots vs 4 DB connections is a design defect"** — wrong; the pooler is in transaction mode.
