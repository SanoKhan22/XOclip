"""Estimate recorded-job peaks locally without sending network requests."""

import argparse
import heapq
import json
import math
from decimal import Decimal, InvalidOperation


def nonnegative_int(value):
    count = int(value)
    if count < 0:
        raise argparse.ArgumentTypeError("must be nonnegative")
    return count


def money(value):
    try:
        amount = Decimal(value)
    except InvalidOperation as error:
        raise argparse.ArgumentTypeError("enter a USD amount") from error
    if not amount.is_finite() or amount < 0:
        raise argparse.ArgumentTypeError("enter a nonnegative USD amount")
    return amount


def percentile(values, percentile_value):
    if not values:
        return None
    return sorted(values)[math.ceil(len(values) * percentile_value) - 1]


def simulate(args):
    # A repeat represents another click for a new job, with a different idempotency key.
    arrivals = sorted(
        ((user * args.arrival_window // args.users) + repeat * args.repeat_interval, user)
        for user in range(args.users)
        for repeat in range(args.jobs_per_user)
    )
    active_until = [0] * args.users
    admitted_by_user = [0] * args.users
    worker_available = [args.cold_start] * args.workers
    waits, turnaround = [], []
    rejected = {"active_job": 0, "daily_jobs": 0, "daily_source_time": 0, "budget": 0}
    remaining_budget = args.budget
    attempts = 0

    for arrival, user in arrivals:
        admitted = admitted_by_user[user]
        if active_until[user] > arrival:
            rejected["active_job"] += 1
            continue
        if args.daily_jobs and admitted >= args.daily_jobs:
            rejected["daily_jobs"] += 1
            continue
        if args.daily_source_seconds and (admitted + 1) * args.source_seconds > args.daily_source_seconds:
            rejected["daily_source_time"] += 1
            continue

        job_attempts = 1 + bool(args.retry_every and (len(waits) + 1) % args.retry_every == 0)
        if args.cost_per_attempt is not None:
            cost = args.cost_per_attempt * job_attempts
            if remaining_budget is not None:
                if cost > remaining_budget:
                    rejected["budget"] += 1
                    continue
                remaining_budget -= cost

        start = max(arrival, heapq.heappop(worker_available))
        finish = start + args.render_seconds * job_attempts
        heapq.heappush(worker_available, finish)
        admitted_by_user[user] += 1
        active_until[user] = finish
        waits.append(start - arrival)
        turnaround.append(finish - arrival)
        attempts += job_attempts

    completed = len(waits)
    busy_seconds = attempts * args.render_seconds
    return {
        "submissions": len(arrivals),
        "admitted": completed,
        "rejected": rejected,
        "simulated_attempts": attempts,
        "queue_wait_p50_s": percentile(waits, 0.50),
        "queue_wait_p95_s": percentile(waits, 0.95),
        "turnaround_p95_s": percentile(turnaround, 0.95),
        "worst_turnaround_s": max(turnaround, default=None),
        "last_job_finished_s_from_start": max(active_until) if completed else None,
        "worker_busy_seconds": busy_seconds,
        "configured_vcpu_seconds": busy_seconds * args.cpu_per_worker,
        "configured_gpu_seconds": busy_seconds * args.gpu_per_worker,
        "status_requests": sum(math.ceil(seconds / args.poll_interval) for seconds in turnaround),
        "input_uploaded_mb": completed * args.input_mb if args.input_mb is not None else None,
        "worker_source_reads_mb": attempts * args.input_mb if args.input_mb is not None else None,
        "estimated_render_cost_usd": str(attempts * args.cost_per_attempt) if args.cost_per_attempt is not None else None,
        "remaining_render_budget_usd": str(remaining_budget) if remaining_budget is not None else None,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--users", type=nonnegative_int, default=200)
    parser.add_argument("--jobs-per-user", type=nonnegative_int, default=1)
    parser.add_argument("--arrival-window", type=nonnegative_int, default=3600, help="seconds, zero for a burst")
    parser.add_argument("--repeat-interval", type=nonnegative_int, default=300, help="seconds between clicks")
    parser.add_argument("--render-seconds", type=nonnegative_int, default=150)
    parser.add_argument("--source-seconds", type=nonnegative_int, default=300)
    parser.add_argument("--workers", type=nonnegative_int, default=2)
    parser.add_argument("--cold-start", type=nonnegative_int, default=0, help="initial worker readiness time in seconds")
    parser.add_argument("--daily-jobs", type=nonnegative_int, default=3, help="per account, zero to disable")
    parser.add_argument("--daily-source-seconds", type=nonnegative_int, default=1200, help="per account, zero to disable")
    parser.add_argument("--retry-every", type=nonnegative_int, default=0, help="simulate one full retry every N admissions")
    parser.add_argument("--poll-interval", type=nonnegative_int, default=3, help="seconds")
    parser.add_argument("--cpu-per-worker", type=nonnegative_int, default=2)
    parser.add_argument("--gpu-per-worker", type=nonnegative_int, default=0)
    parser.add_argument("--input-mb", type=nonnegative_int, help="assumed source size in decimal MB")
    parser.add_argument("--cost-per-attempt", type=money, help="measured or assumed USD per render attempt")
    parser.add_argument("--budget", type=money, help="hypothetical limit in USD for this batch")
    args = parser.parse_args()
    for name in ("users", "jobs_per_user", "render_seconds", "source_seconds", "workers", "poll_interval"):
        if not getattr(args, name):
            parser.error(f"--{name.replace('_', '-')} must be positive")
    if args.budget is not None and args.cost_per_attempt is None:
        parser.error("--budget requires --cost-per-attempt")
    print(json.dumps(simulate(args), indent=2))


if __name__ == "__main__":
    main()
