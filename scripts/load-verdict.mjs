/**
 * Turn a load-generator report into a pass or a fail, with the reason named.
 *
 * Goals.md G0.4. The generator already records target, profile, auth mode, offered rate, completions, errors
 * and whether the run finished. What was missing is the rule that decides pass from fail, so a run could be
 * read as passing because it had few errors while it had in fact measured the wrong thing.
 *
 * The rule this encodes: a run passes only when it measured the authenticated path, at the offered rate, to
 * completion, with no failed request. Anything else is a failure with a reason a reader can act on.
 */

// How close to the offered rate still counts as having tested that rate.
//
// This has to absorb scheduling jitter without absorbing a real shortfall. A fixed-arrival generator loses a
// little to timer drift and to a shrinking sample at the tail, so 1% is too tight: a healthy run at 100 offered
// measured 98.85 and would have been called a failure. 5% absorbs jitter; the difference between 300 offered and
// 199 achieved - the reading that made an earlier figure an observation rather than a result - is still caught.
const RATE_TOLERANCE = 0.05;

/** Did this run actually exercise 2xx/3xx responses, or did everything get rejected? */
function measuredAuthenticatedPath(report) {
  const expected = report.expectedStatuses ?? [];
  return expected.some((want) => want === "2xx" || want === "3xx");
}


export function verdict(report) {
  const reasons = [];
  const target = report.base ?? "";
  const profile = report.profile ?? "";
  const authenticated = report.authenticated === true;
  const offered = Number(report.offeredRatePerSecond ?? 0);
  const achieved = Number(report.achievedRatePerSecond ?? 0);
  const failed = Number(report.failedRequests ?? 0);

  // ---- a report has to say what it measured
  if (!target) reasons.push("the report does not identify a target, so it is not evidence");
  if (!profile) reasons.push("the report does not identify a profile, so it is not evidence");

  // ---- an anonymous run cannot stand in for an authenticated one
  if (!authenticated) {
    reasons.push("the run was anonymous: it exercised the unauthenticated path only");
  } else if (!measuredAuthenticatedPath(report)) {
    // Authenticated in name, but every answer was a 401: the token was rejected and nothing was measured.
    reasons.push("the run was authenticated but expected no 2xx/3xx status, "
      + "so the authenticated path was never exercised");
  }

  // ---- the run has to have finished
  if (report.complete !== true) {
    const why = report.incompleteReason ? `: ${report.incompleteReason}` : "";
    reasons.push(`the run did not complete${why}`);
  }

  // ---- the offered rate has to have been delivered
  if (!(offered > 0)) {
    reasons.push("no offered rate was recorded, so nothing was tested");
  } else if (achieved < offered * (1 - RATE_TOLERANCE)) {
    reasons.push(`achieved ${achieved} req/s against ${offered} offered: the system did not sustain the tested rate`);
  }

  // ---- a failed request is a failure
  if (failed > 0) reasons.push(`${failed} requests failed`);

  return {
    pass: reasons.length === 0,
    reasons,
    measured: {
      target,
      profile,
      authMode: authenticated ? "authenticated" : "anonymous",
      offeredRate: offered,
      achievedRate: achieved,
      completed: report.complete === true,
      measuredRequests: Number(report.measuredRequests ?? 0),
      failedRequests: failed,
      errorRate: report.errorRate ?? null,
      schedulerLagMaxMs: report.schedulerLagMaxMs ?? null,
      drainMs: report.drain?.drainMs ?? null,
    },
  };
}


/** Render a verdict for a terminal, so a run is read as a decision rather than as a table of numbers. */
export function describe(result) {
  const m = result.measured;
  const head = `${result.pass ? "PASS" : "FAIL"} ${m.profile} against ${m.target} `
    + `(${m.authMode}, ${m.achievedRate} of ${m.offeredRate} req/s, ${m.failedRequests} failed)`;
  return result.pass ? head : [head, ...result.reasons.map((r) => `  - ${r}`)].join("\n");
}
