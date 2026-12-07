/**
 * What the Twitch source card says, and what its button does (Goals.md G1.3 D5).
 *
 * Kept out of the component so the decision can be tested without a browser. The render is still untested in
 * this tree; that gap is recorded in PROGRESS.md rather than papered over.
 *
 * The rule: the button must never do the wrong thing in a state a creator can meet. Submitting while a download
 * runs starts a second one; leaving no way forward after a failure strands them.
 */

const FETCHING = "Fetching from Twitch… This can take a minute for a long recording.";
const GENERIC_FAILURE = "This recording could not be fetched from Twitch. Try again, or upload an MP4 instead.";

/** The card for one acquisition state. Unknown states are treated as `empty`, not as an error. */
export function acquisitionCard(status) {
  const state = status?.state ?? "empty";
  if (state === "pending") {
    return { state, action: "none", retryable: false, showSpinner: true, message: FETCHING };
  }
  if (state === "failed") {
    return {
      state, action: "retry", retryable: true, showSpinner: false,
      // The API sends a reason; rendering an empty paragraph would be worse than a generic line.
      message: status?.reason || GENERIC_FAILURE,
    };
  }
  if (state === "ready") {
    return { state, action: "none", retryable: false, showSpinner: false, message: "" };
  }
  // `empty`, and anything this client has not learned yet: the way forward is to start.
  return { state: "empty", action: "submit", retryable: false, showSpinner: false, message: "" };
}

/** Whether the confirm control should be disabled. */
export function submitBlocked({ previewing, acquisition }) {
  if (previewing) return true;
  const { state } = acquisitionCard(acquisition);
  // `failed` is deliberately allowed: a retry is a submit from the button's point of view.
  return state === "pending" || state === "ready";
}

/** A line that names the recording, so a queue of cards is not interchangeable. */
export function describeAcquisition(status, title) {
  const { state } = acquisitionCard(status);
  const named = title ? `“${title}”` : "This recording";
  if (state === "pending") return `${named} is being fetched from Twitch.`;
  if (state === "ready") return `${named} is ready.`;
  if (state === "failed") return `${named} could not be fetched.`;
  return `${named} has not been fetched yet.`;
}

/**
 * The body for `POST /jobs` from a finished acquisition, or `null` when there is nothing to submit.
 *
 * An acquired recording is already a `ready` upload row, so it starts a job through the same call an uploaded
 * file uses. Before this existed the card told the creator to "Choose Make clips" and no control did anything,
 * because nothing carried the acquired `source_id` to the job endpoint.
 */
export function acquiredJobBody(acquisition, creatorId, options) {
  if (acquisition?.state !== "ready" || !acquisition.source_id) return null;
  return { source_id: acquisition.source_id, ...(creatorId ? { creator_id: creatorId } : {}), options };
}

/**
 * Reconcile the two acquisition shapes into one.
 *
 * `GET /twitch-vod/status` answers `state`; `POST /twitch-vod/jobs` answers `status` with the row's own column
 * names. Both describe the same thing, and the card stored whichever arrived last — so after a successful fetch
 * it read `state === undefined`, fell through to "start a fetch", and showed **Fetch from Twitch again** while a
 * download was already running. Reconciling in one place stops either screen from depending on which call
 * answered.
 */
export function asAcquisition(body) {
  if (!body || typeof body !== "object") return { state: "empty", source_id: undefined, reason: undefined, retryable: false };
  // `state` is the status endpoint's word; `status` is the row's. A database `rejected` is a failed fetch, not a
  // spinner, so it is translated rather than passed through.
  const raw = body.state ?? body.status;
  const state = raw === "rejected" ? "failed" : raw === "ready" || raw === "pending" || raw === "failed" ? raw : "empty";
  return {
    state,
    source_id: body.source_id ?? body.id ?? undefined,
    reason: body.reason ?? body.acquisition_reason ?? undefined,
    retryable: state === "failed",
  };
}
