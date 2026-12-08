/**
 * Classify why the editor could not load (Goals.md G2.4).
 *
 * Written after a live report where the panel said "Couldn't load this clip's edit" for what was actually a 502 from the
 * proxy during a network blip. Telling a creator their clip is broken when the network hiccuped is both wrong and
 * alarming, and the only remedy offered was a single manual retry.
 *
 * The split that matters is intent: a 5xx says "try again", a 401 says "sign in", a 404 says "this is gone". Retrying a
 * 401 can never succeed, and hiding a 502 behind a permanent-looking error makes a temporary problem look permanent.
 */
export type LoadFailure = "transient" | "signed-out" | "missing" | "refused";

export function classifyLoadFailure(status: number): LoadFailure {
  if (status === 401 || status === 403) return "signed-out";
  if (status === 404) return "missing";
  if (status >= 400 && status < 500) return "refused";
  // 0 is a dropped connection, and anything 5xx is the moment rather than the clip.
  return "transient";
}

export function shouldRetry(status: number): boolean {
  return classifyLoadFailure(status) === "transient";
}

export function loadMessage(failure: LoadFailure): string {
  if (failure === "signed-out") return "Your session ended. Reload the page to sign in again.";
  if (failure === "missing") return "This clip is no longer available.";
  if (failure === "refused") return "This clip’s edit couldn’t be opened.";
  return "Couldn’t reach the server. Retrying…";
}
